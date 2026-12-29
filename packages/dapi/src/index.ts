/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */


import type { z } from "zod";

export { defineTool } from "./tool";
export type { Tool, GenericTool, Environment } from "./tool";

export { catalog, tools, toolByName, isToolName } from "./catalog";
export type { AnyTool, ToolName, ToolByName, ToolInput, ToolArgs, ToolOutput, ToolResult } from "./catalog";

export { Time, NonNegativeTime, TIME_FORMS } from "./time";
export type { TimeInput } from "./time";

export { DapiError, isDapiError } from "./errors";
export type { DapiErrorCode, DapiErrorDetails } from "./errors";

export { MAX_FRAMES_PER_SHEET, Bytes } from "./schemas";

export { MCP_HOST, MCP_PORT, MCP_BETA_PORT, MCP_PATH, MCP_URL, mcpUrl } from "./mcp";
export { JSON_SCHEMA_DIALECT, toolJsonSchemas } from "./json-schema";
export type { ToolJsonSchemas } from "./json-schema";
export { DAPI_WIRE } from "./ipc";
export type { DapiCall, DapiCancel, DapiProgress, DapiReply } from "./ipc";
export { FRAME_CAP } from "./tools/grab";
export { ISSUE_LOG_TAIL } from "./tools/report";
export { LOG_TAIL, LOG_MESSAGE_MAX } from "./tools/logs";
export { FONT_LIMIT } from "./tools/fonts";
export { TimelineEventInput, TimelineEventRecord, timelineEvent } from "./tools/timeline-event";
export type { TimelineEventArgs, TimelineEventOutput } from "./tools/timeline-event";
export { VideoWorkflow, VideoStyle, VideoFormat, VideoLength, VideoSource, VideoSkillSelection, videoSkill } from "./tools/video-skill";
export type { VideoSkillArgs, VideoSkillOutput } from "./tools/video-skill";
export { NOTE_TEXT_MAX } from "./tools/notes";
export * from "./production";
export { generatedPath } from "./tools/generate";
export {
  BYOK_FIELDS,
  BYOK_JOB_PREFIX,
  BYOK_MODEL_IDS,
  BYOK_PROVIDER_IDS,
  byokCatalog,
  byokDefaultModel,
  byokFindModel,
  ByokError,
  byokCloudOnlyFlag,
  isByokJobId,
  isByokProvider,
} from "./byok";
export type { ByokErrorReason, ByokImage, ByokImportRequest, ByokImportedFile, ByokInput, ByokJobStatus, ByokJobView, ByokProvider, ByokTarget } from "./byok";
export {
  LOCAL_JOB_PREFIX,
  LOCAL_MODELS,
  LOCAL_MODEL_IDS,
  SAM_SIZES,
  WEAK_IOU,
  isLocalJobId,
  isLocalModel,
  samDetails,
  samRequest,
} from "./local";
export type { LocalModelId, LocalRequest, SamDetails, SamRequest } from "./local";

// Named request and result types, for handlers that spell out their
// signature. Each is the parsed (output) side of the tool's schema.
import type { ImageRef as ImageRefSchema, LogEntry as LogEntrySchema, LogLevel as LogLevelSchema, TimecodedImage as TimecodedImageSchema } from "./schemas";
import type { CheckIssue as CheckIssueSchema, CheckIssueCode as CheckIssueCodeSchema } from "./tools/check";
import type { ExportFormat as ExportFormatSchema, ExportSettings as ExportSettingsSchema } from "./tools/export";
import type { FrameQuality as FrameQualitySchema } from "./tools/grab";
import type { TranscriptSegment as TranscriptSegmentSchema, TranscriptWord as TranscriptWordSchema } from "./tools/transcribe";
import type { FontFamily as FontFamilySchema } from "./tools/fonts";
import type { ToolArgs, ToolOutput, ToolResult } from "./catalog";

export type LogLevel = z.output<typeof LogLevelSchema>;
export type LogEntry = z.output<typeof LogEntrySchema>;
export type TimecodedImage = z.output<typeof TimecodedImageSchema>;
export type ImageRef = z.output<typeof ImageRefSchema>;
export type CheckIssueCode = z.output<typeof CheckIssueCodeSchema>;
export type CheckIssue = z.output<typeof CheckIssueSchema>;
export type ExportFormat = z.output<typeof ExportFormatSchema>;
export type ExportSettings = z.output<typeof ExportSettingsSchema>;
export type FrameQuality = z.output<typeof FrameQualitySchema>;
export type TranscriptWord = z.output<typeof TranscriptWordSchema>;
export type TranscriptSegment = z.output<typeof TranscriptSegmentSchema>;
export type FontFamily = z.output<typeof FontFamilySchema>;

export type OpenRequest = ToolArgs<"open">;
export type OpenResult = ToolResult<"open">;
export type ContextResult = ToolResult<"context">;
export type CaptureRequest = ToolArgs<"capture">;
export type CaptureResult = ToolResult<"capture">;
export type CheckRequest = ToolArgs<"check">;
export type CheckResult = ToolResult<"check">;
export type ExportRequest = ToolArgs<"export">;
export type ExportResult = ToolResult<"export">;
export type LogsRequest = ToolArgs<"logs">;
export type ScreenshotResult = ToolResult<"screenshot">;
export type ScreenshotOutput = ToolOutput<"screenshot">;
export type MediaProbeRequest = ToolArgs<"probe">;
export type MediaFrameRequest = ToolArgs<"grab">;
export type MediaFrameResult = ToolResult<"grab">;
export type MediaTranscribeRequest = ToolArgs<"transcribe">;
export type MediaTranscribeResult = ToolResult<"transcribe">;
export type MediaFilmstripRequest = ToolArgs<"filmstrip">;
export type MediaFilmstripResult = ToolResult<"filmstrip">;
export type MediaWaveformRequest = ToolArgs<"waveform">;
export type MediaWaveformResult = ToolResult<"waveform">;
export type MediaListenRequest = ToolArgs<"listen">;
export type MediaListenResult = ToolResult<"listen">;
export type SemanticListenRequest = ToolArgs<"semantic_listen">;
export type SemanticListenResult = ToolResult<"semantic_listen">;
export type GenerateRequest = ToolArgs<"generate">;
export type GenerationResult = ToolResult<"job">;
export type GenerationJob = ToolOutput<"job">;
export type GenerationEstimate = Extract<ToolResult<"generate">, { credits: number }>;
export type JobRequest = ToolArgs<"job">;
export type FontsRequest = ToolArgs<"fonts">;
export type ReportRequest = ToolArgs<"report">;
export type TimelineEventRequest = ToolArgs<"timeline_event">;
export type TimelineEventResult = ToolResult<"timeline_event">;
