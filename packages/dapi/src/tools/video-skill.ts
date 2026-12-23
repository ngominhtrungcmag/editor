import { z } from "zod";
import { defineTool } from "../tool";

export const VideoWorkflow = z.enum(["none", "code-to-film", "product-launch", "faceless-explainer", "talking-head-recut", "motion-graphics", "social-short"]);
export const VideoStyle = z.enum(["cinematic", "editorial", "collage", "3d-brand", "minimal", "documentary"]);
export const VideoFormat = z.enum(["16:9", "9:16", "1:1", "4:5"]);
export const VideoLength = z.enum(["auto", "15s", "30s", "60s"]);
export const VideoSource = z.enum(["project", "website", "files"]);
export const VideoSkillSelection = z.object({
  workflow: VideoWorkflow,
  style: VideoStyle,
  format: VideoFormat,
  length: VideoLength,
  source: VideoSource,
  sourceUrl: z.string(),
});

export const videoSkill = defineTool({
  name: "video_skill",
  title: "Video skill selection",
  description: "Read or update the active project's video setup: workflow, visual style, output format, length, and source material. Workflow `none` turns setup off and sends chat prompts as written. sourceUrl applies when source is `website`. The selection is shared by the editor chat and MCP/DAPI agents.",
  input: z.object({
    operation: z.enum(["get", "set"]),
    workflow: VideoWorkflow.optional(),
    style: VideoStyle.optional(),
    format: VideoFormat.optional(),
    length: VideoLength.optional(),
    source: VideoSource.optional(),
    sourceUrl: z.url({ protocol: /^https?$/ }).optional(),
  }).superRefine((value, ctx) => {
    if (value.operation === "set" && Object.entries(value).every(([key, field]) => key === "operation" || field === undefined)) {
      ctx.addIssue({ code: "custom", message: "set requires at least one setting" });
    }
  }),
  output: z.object({ projectId: z.string(), selection: VideoSkillSelection }),
  environment: "renderer",
});

export type VideoSkillArgs = z.output<typeof videoSkill.input>;
export type VideoSkillOutput = z.output<typeof videoSkill.output>;
