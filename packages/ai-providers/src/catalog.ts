/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const PROVIDER_IDS = ["google", "fal", "elevenlabs", "apple", "openai", "runway"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export function isProviderId(value: unknown): value is ProviderId {
  return PROVIDER_IDS.some((id) => id === value);
}

export const providerCatalog = {
  google: {
    displayName: "Google Gemini",
    credentialValidation: true,
    keyless: false,
    models: [
      {
        id: "gemini-3.8-flash-tts",
        displayName: "Gemini 3.8 Flash TTS",
        capability: "text-to-speech",
        lifecycle: "unary",
        canCancel: false,
        input: {
          prompt: { maxLength: 16_000 },
          style: { maxLength: 1_000 },
          voice: {
            default: "Kore",
            values: [
              "Zephyr",
              "Puck",
              "Charon",
              "Kore",
              "Fenrir",
              "Leda",
              "Orus",
              "Aoede",
              "Callirrhoe",
              "Autonoe",
              "Enceladus",
              "Iapetus",
              "Umbriel",
              "Algieba",
              "Despina",
              "Erinome",
              "Algenib",
              "Rasalgethi",
              "Laomedeia",
              "Achernar",
              "Alnilam",
              "Schedar",
              "Gacrux",
              "Pulcherrima",
              "Achird",
              "Zubenelgenubi",
              "Vindemiatrix",
              "Sadachbia",
              "Sadaltager",
              "Sulafat",
            ],
          },
      },
      output: ["audio/wav"],
      },
      {
        id: "lyria-3.5",
        displayName: "Lyria 3.5",
        capability: "text-to-music",
        lifecycle: "unary",
        canCancel: false,
        input: { prompt: { maxLength: 4_000 } },
        output: ["audio/mpeg"],
      },
    ],
  },
  fal: {
    displayName: "fal.ai",
    credentialValidation: false,
    keyless: false,
    models: [
      {
        id: "fal-ai/flux-2/klein/9b",
        displayName: "FLUX.2 Klein 9B",
        capability: "text-to-image",
        lifecycle: "queue",
        canCancel: true,
        input: {
          prompt: { maxLength: 4_000 },
          imageSize: {
            default: "landscape_4_3",
            values: ["square_hd", "square", "portrait_4_3", "portrait_16_9", "landscape_4_3", "landscape_16_9"],
          },
          numImages: { min: 1, max: 4, default: 1 },
          outputFormat: { default: "jpeg", values: ["jpeg", "png", "webp"] },
      },
      output: ["image/jpeg", "image/png", "image/webp"],
      },
      {
        id: "fal-ai/flux-2/klein/9b/edit",
        displayName: "FLUX.2 Klein 9B Edit",
        capability: "image-edit",
        lifecycle: "queue",
        canCancel: true,
        input: {
          prompt: { maxLength: 4_000 },
          // Sent as data URIs. fal documents at most 4 images; the byte caps are ours (no documented request limit).
          images: { min: 1, max: 4, maxBytes: 10 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024, mediaTypes: ["image/png", "image/jpeg", "image/webp"] },
          // Omitted: fal uses the first input image's size.
          imageSize: { values: ["square_hd", "square", "portrait_4_3", "portrait_16_9", "landscape_4_3", "landscape_16_9"] },
          numImages: { min: 1, max: 4, default: 1 },
          outputFormat: { default: "png", values: ["jpeg", "png", "webp"] },
        },
        output: ["image/jpeg", "image/png", "image/webp"],
      },
      {
        id: "fal-ai/veo3.1/fast",
        displayName: "Veo 3.1 Fast",
        capability: "text-to-video",
        lifecycle: "queue",
        canCancel: true,
        input: {
          prompt: { maxLength: 4_000 },
          images: { min: 1, max: 2, maxBytes: 10 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024, mediaTypes: ["image/png", "image/jpeg"] },
          aspectRatio: { default: "16:9", values: ["16:9", "9:16"] },
          resolution: { default: "720p", values: ["720p", "1080p"] },
          duration: { default: 8, values: [4, 6, 8] },
          generateAudio: { default: false },
        },
        output: ["video/mp4"],
      },
    ],
  },
  runway: {
    displayName: "Runway",
    credentialValidation: false,
    keyless: false,
    models: [
      {
        id: "veo3.1",
        displayName: "Veo 3.1 (Runway)",
        capability: "text-to-video",
        lifecycle: "queue",
        canCancel: true,
        input: {
          prompt: { maxLength: 1_000 },
          images: { min: 1, max: 2, maxBytes: 3_500_000, maxTotalBytes: 7_000_000, mediaTypes: ["image/png", "image/jpeg"] },
          aspectRatio: { default: "16:9", values: ["16:9", "9:16"] },
          resolution: { default: "720p", values: ["720p", "1080p"] },
          duration: { default: 8, values: [4, 6, 8] },
          generateAudio: { default: false },
        },
        output: ["video/mp4"],
      },
    ],
  },
  openai: {
    displayName: "OpenAI",
    credentialValidation: true,
    keyless: false,
    models: [
      {
        id: "gpt-realtime-2.1-mini",
        displayName: "OpenAI TTS",
        capability: "text-to-speech",
        lifecycle: "unary",
        canCancel: false,
        input: {
          prompt: { maxLength: 4_096 },
          voice: { default: "alloy", values: ["alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar"] },
        },
        output: ["audio/wav"],
      },
      {
        id: "gpt-image-2.6-sunburst",
        displayName: "GPT Image 2.6 Sunburst",
        capability: "text-to-image",
        lifecycle: "unary",
        canCancel: false,
        input: {
          prompt: { maxLength: 4_000 },
          images: { min: 1, max: 4, maxBytes: 10 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024, mediaTypes: ["image/png", "image/jpeg", "image/webp"] },
          imageSize: { default: "1024x1024", values: ["1024x1024", "1536x1152", "1152x1536"] },
        },
        output: ["image/png"],
      },
    ],
  },
  elevenlabs: {
    displayName: "ElevenLabs",
    credentialValidation: true,
    keyless: false,
    models: [
      {
        id: "eleven_multilingual_v2",
        displayName: "Eleven Multilingual v2",
        capability: "text-to-speech",
        lifecycle: "unary",
        canCancel: false,
        input: {
          prompt: { maxLength: 10_000 },
          voice: {
            default: "George",
            values: ["George", "Sarah", "Daniel", "Alice", "Brian", "Jessica", "Laura", "Charlie", "River", "Matilda"],
          },
      },
      output: ["audio/mpeg"],
      },
      {
        // Eleven Music `POST /v1/music`: prompt and length only (no composition plan).
        id: "music_v1",
        displayName: "Eleven Music",
        capability: "text-to-music",
        lifecycle: "unary",
        canCancel: false,
        input: {
          prompt: { maxLength: 4_000 },
          // Seconds; the API takes 3000..600000 ms. Omitted: the model picks a length.
          duration: { min: 3, max: 600 },
        },
        output: ["audio/mpeg"],
      },
      {
        // `POST /v1/sound-generation`.
        id: "eleven_text_to_sound_v3",
        displayName: "Eleven Sound Effects v3",
        capability: "text-to-sfx",
        lifecycle: "unary",
        canCancel: false,
        input: {
          prompt: { maxLength: 1_000 },
          // Seconds, 0.5..30 as documented. Omitted: the model guesses from the prompt.
          duration: { min: 0.5, max: 30 },
          loop: { default: false },
        },
        output: ["audio/mpeg"],
      },
      {
        // `POST /v1/sound-generation`.
        id: "eleven_text_to_sound_v2",
        displayName: "Eleven Sound Effects",
        capability: "text-to-sfx",
        lifecycle: "unary",
        canCancel: false,
        input: {
          prompt: { maxLength: 1_000 },
          // Seconds, 0.5..30 as documented. Omitted: the model guesses from the prompt.
          duration: { min: 0.5, max: 30 },
          loop: { default: false },
        },
        output: ["audio/mpeg"],
      },
    ],
  },
  // On this Mac: no key (the user only enables it), free, macOS only. The helper picks the best installed voice.
  apple: {
    displayName: "Apple (on this Mac)",
    credentialValidation: false,
    keyless: true,
    platforms: ["darwin"],
    models: [
      {
        id: "apple-speech",
        displayName: "Apple Speech",
        capability: "text-to-speech",
        lifecycle: "unary",
        canCancel: false,
        input: {
          prompt: { maxLength: 10_000 },
          voice: {
            default: "en-US",
            values: ["en-US", "en-GB", "en-AU", "vi-VN", "fr-FR", "de-DE", "es-ES", "it-IT", "pt-BR", "ja-JP", "zh-CN", "ko-KR"],
          },
      },
      output: ["audio/wav"],
      },
      {
        // VideoToolbox super resolution (macOS 26+). This Mac reports its factors; the helper refuses any other.
        id: "apple-upscale",
        displayName: "Apple Upscale",
        capability: "image-upscale",
        lifecycle: "unary",
        canCancel: false,
        input: {
          images: { min: 1, max: 1, maxBytes: 50 * 1024 * 1024, maxTotalBytes: 50 * 1024 * 1024, mediaTypes: ["image/png", "image/jpeg", "image/webp"] },
          scale: { default: 4, values: [4] },
        },
        output: ["image/png"],
      },
    ],
  },
} as const;


type ProviderEntry = (typeof providerCatalog)[ProviderId];
export type CatalogModel = ProviderEntry["models"][number];
export type ModelId = CatalogModel["id"];
export type ModelCapability = CatalogModel["capability"];

/** The model a request without `model` runs: the provider's first. */
export function defaultModel(provider: ProviderId): CatalogModel {
  return providerCatalog[provider].models[0];
}

/** The provider's model with this id; undefined when the provider does not offer it. */
export function findModel(provider: ProviderId, id: unknown): CatalogModel | undefined {
  return providerCatalog[provider].models.find((model) => model.id === id);
}

type Fal = Extract<CatalogModel, { id: "fal-ai/flux-2/klein/9b" }>;
type FalEdit = Extract<CatalogModel, { id: "fal-ai/flux-2/klein/9b/edit" }>;
type Google = Extract<CatalogModel, { capability: "text-to-speech"; id: "gemini-3.8-flash-tts" }>;
type ElevenLabs = Extract<CatalogModel, { id: "eleven_multilingual_v2" }>;
type Apple = Extract<CatalogModel, { id: "apple-speech" }>;

/** An input image as an adapter takes it: validated bytes, the type the caller says they are. */
export type InputImage = { mediaType: string; bytes: Uint8Array<ArrayBuffer> };

type VideoModel = Extract<CatalogModel, { capability: "text-to-video" }>;
type OpenAiSpeech = (typeof providerCatalog.openai.models)[0];
type OpenAiImage = (typeof providerCatalog.openai.models)[1];

export type GenerateInput =
  | {
      model: VideoModel["id"];
      prompt: string;
      images?: InputImage[];
      aspectRatio?: VideoModel["input"]["aspectRatio"]["values"][number];
      resolution?: VideoModel["input"]["resolution"]["values"][number];
      duration?: VideoModel["input"]["duration"]["values"][number];
      generateAudio?: boolean;
    }
  | { model: OpenAiSpeech["id"]; prompt: string; voice?: OpenAiSpeech["input"]["voice"]["values"][number] }
  | { model: OpenAiImage["id"]; prompt: string; images?: InputImage[]; imageSize?: OpenAiImage["input"]["imageSize"]["values"][number] }
  | { model: "lyria-3.5"; prompt: string }
  | { model: Google["id"]; prompt: string; style?: string; voice?: Google["input"]["voice"]["values"][number] }
  | {
      model: Fal["id"];
      prompt: string;
      imageSize?: Fal["input"]["imageSize"]["values"][number];
      numImages?: number;
      outputFormat?: Fal["input"]["outputFormat"]["values"][number];
    }
  | {
      model: FalEdit["id"];
      prompt: string;
      images: InputImage[];
      imageSize?: FalEdit["input"]["imageSize"]["values"][number];
      numImages?: number;
      outputFormat?: FalEdit["input"]["outputFormat"]["values"][number];
    }
  | { model: ElevenLabs["id"]; prompt: string; voice?: ElevenLabs["input"]["voice"]["values"][number] }
  | { model: "music_v1"; prompt: string; duration?: number }
  | { model: "eleven_text_to_sound_v2" | "eleven_text_to_sound_v3"; prompt: string; duration?: number; loop?: boolean }
  | { model: Apple["id"]; prompt: string; voice?: Apple["input"]["voice"]["values"][number] }
  | { model: "apple-upscale"; images: InputImage[]; scale?: 4 };
