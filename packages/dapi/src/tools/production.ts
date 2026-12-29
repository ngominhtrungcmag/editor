/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { z } from "zod";
import { CreativeIntent, ShotContract } from "../production";
import { ImageRef, TimecodedImage } from "../schemas";
import { defineTool } from "../tool";

/**
 * The same schema, refusing unknown keys at every depth: the contracts strip
 * them, and a caller must not think a `status` or `approved` it sent counted.
 */
function strict<T extends z.ZodType>(schema: T): T {
  const def = (schema as any)._zod.def;
  const clone = (patch: object) => z.clone(schema, { ...def, ...patch });
  switch (def.type) {
    case "object":
      return clone({ shape: Object.fromEntries(Object.entries(def.shape).map(([key, value]) => [key, strict(value as z.ZodType)])), catchall: z.never() });
    case "array":
      return clone({ element: strict(def.element) });
    case "union":
      return clone({ options: def.options.map(strict) });
    // One object per branch: two strict halves of an intersection publish a JSON Schema nothing satisfies.
    case "intersection":
      return strict(z.discriminatedUnion(def.left.def.discriminator, def.left.options.map((option: z.ZodObject) => option.extend(def.right.shape))) as unknown as T);
    case "optional":
    case "default":
      return clone({ innerType: strict(def.innerType) });
    default:
      return schema;
  }
}

const Id = z.string().min(1);

/** What each operation cannot do without. */
function requireFields(needs: Record<string, "intent" | "shots" | "shotId" | "path">) {
  return (value: { operation: string } & Record<string, unknown>, ctx: z.RefinementCtx) => {
    const key = needs[value.operation];
    if (key && value[key] === undefined) ctx.addIssue({ code: "custom", path: [key], message: `${value.operation} requires ${key}` });
  };
}

const dir = z.string().min(1).optional().describe("absolute path of the project folder; omit it for the project this session works in");
const productionId = Id.optional().describe("a specific production; omit it for the project's current one");

export const production = defineTool({
  name: "production",
  title: "Film production",
  description:
    "A film production the app keeps and judges itself: `create` it from a creative intent, `plan` its shots, then work shot by shot with the `shot` tool; `status` reads it, `finalize` checks an exported video, `resume` picks it up after an interruption, `cancel` ends it. The app takes its own pictures and records its own verdicts. A person approves the plan in the app's Film tab before any shot can render, and decides whatever the app cannot judge; the app approves a shot when every gate passes. No operation accepts an approval, a status or proof.",
  input: z
    .strictObject({
      operation: z.enum(["create", "plan", "status", "finalize", "resume", "cancel"]),
      dir,
      productionId,
      intent: strict(CreativeIntent).optional().describe("create: what the film must be"),
      shots: z.array(strict(ShotContract)).min(1).max(100).optional().describe("plan: every shot's contract"),
      path: z
        .string()
        .regex(/^(\/|[A-Za-z]:[\\/]|\\\\)/, "path must be absolute")
        .optional()
        .describe("finalize: absolute path of the exported video. It is the file to be checked, not proof of anything"),
    })
    .superRefine(requireFields({ create: "intent", plan: "shots", finalize: "path" })),
  output: z.looseObject({}),
  environment: "main",
});

export const shot = defineTool({
  name: "shot",
  title: "Production shot",
  description:
    "One shot of the current film production: `list` the shots, `get` one, `render` it from the project's source, `review` the render against its contract, or read the repair `brief` for its defects. The app renders, measures and reviews; approving is a person's action in the app.",
  input: z
    .strictObject({
      operation: z.enum(["list", "get", "render", "review", "brief"]),
      dir,
      productionId,
      shotId: Id.optional().describe("every operation but list: the shot's id"),
    })
    .superRefine(requireFields({ get: "shotId", render: "shotId", review: "shotId", brief: "shotId" })),
  output: z.looseObject({ images: z.array(ImageRef).optional().describe("render, review: the pictures, written to disk") }),
  result: z.looseObject({ images: z.array(TimecodedImage).optional() }),
  environment: "main",
});
