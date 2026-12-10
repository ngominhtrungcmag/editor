/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const PROVIDER_IDS = ["google", "fal", "elevenlabs"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export function isProviderId(value: unknown): value is ProviderId {
  return PROVIDER_IDS.some((id) => id === value);
}

export const providerCatalog = {
  google: {
    displayName: "Google Gemini",
    credentialValidation: true,
    model: {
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
  },
  fal: {
    displayName: "fal.ai",
    credentialValidation: false,
    model: {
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
  },
  elevenlabs: {
    displayName: "ElevenLabs",
    credentialValidation: true,
    model: {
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
  },
} as const;

type Google = typeof providerCatalog.google.model;
type Fal = typeof providerCatalog.fal.model;
type ElevenLabs = typeof providerCatalog.elevenlabs.model;
export type ModelId = Google["id"] | Fal["id"] | ElevenLabs["id"];
export type GenerateInput =
  | {
      model: Google["id"];
      prompt: string;
      style?: string;
      voice?: Google["input"]["voice"]["values"][number];
    }
  | {
      model: Fal["id"];
      prompt: string;
      imageSize?: Fal["input"]["imageSize"]["values"][number];
      numImages?: number;
      outputFormat?: Fal["input"]["outputFormat"]["values"][number];
    }
  | {
      model: ElevenLabs["id"];
      prompt: string;
      voice?: ElevenLabs["input"]["voice"]["values"][number];
    };
