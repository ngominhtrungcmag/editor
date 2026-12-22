/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { z } from "zod";
import { defineTool } from "../tool";
import { AssetPath } from "../schemas";

const evidence = z.object({
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  speaker: z.string().optional(),
  quote: z.string().optional(),
});

export const semanticListen = defineTool({
  name: "semantic_listen",
  title: "Ask about audio",
  description: "Transcribe audio with the embedded local speech model, then ask an explicitly selected local or BYOK language model. Returns timestamped evidence when the language model supplies it. Cloud fallback is disabled.",
  input: z.object({
    path: AssetPath,
    question: z.string().min(1),
    source: z.enum(["voicestudio-local", "byok"]).default("voicestudio-local"),
    provider: z.string().min(1),
    rawAudio: z.boolean().optional().default(false),
  }),
  output: z.object({
    answer: z.string(),
    evidence: z.array(evidence),
    evidenceStatus: z.enum(["present", "none"]),
    transcript: z.object({
      version: z.literal(1),
      language: z.string().optional(),
      cues: z.array(z.object({
        id: z.string(),
        startMs: z.number().nonnegative(),
        endMs: z.number().nonnegative(),
        text: z.string(),
        speaker: z.string().optional(),
        words: z.array(z.object({
          text: z.string(),
          startMs: z.number().nonnegative(),
          endMs: z.number().nonnegative(),
          confidence: z.number().optional(),
        })).optional(),
      })),
    }),
  }),
  environment: "renderer",
});

