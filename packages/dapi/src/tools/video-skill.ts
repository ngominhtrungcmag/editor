import { z } from "zod";
import { defineTool } from "../tool";

export const VideoWorkflow = z.enum(["code-to-film", "product-launch", "faceless-explainer", "talking-head-recut", "motion-graphics", "social-short"]);
export const VideoStyle = z.enum(["cinematic", "editorial", "collage", "3d-brand", "minimal", "documentary"]);
export const VideoFormat = z.enum(["16:9", "9:16", "1:1", "4:5"]);
export const VideoSkillSelection = z.object({ workflow: VideoWorkflow, style: VideoStyle, format: VideoFormat });

export const videoSkill = defineTool({
  name: "video_skill",
  title: "Video skill selection",
  description: "Read or update the active project's video workflow, visual style, and output format. The selection is shared by the editor chat and MCP/DAPI agents.",
  input: z.object({
    operation: z.enum(["get", "set"]),
    workflow: VideoWorkflow.optional(),
    style: VideoStyle.optional(),
    format: VideoFormat.optional(),
  }).superRefine((value, ctx) => {
    if (value.operation === "set" && value.workflow === undefined && value.style === undefined && value.format === undefined) {
      ctx.addIssue({ code: "custom", message: "set requires workflow, style, or format" });
    }
  }),
  output: z.object({ projectId: z.string(), selection: VideoSkillSelection }),
  environment: "renderer",
});

export type VideoSkillArgs = z.output<typeof videoSkill.input>;
export type VideoSkillOutput = z.output<typeof videoSkill.output>;
