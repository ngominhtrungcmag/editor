/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Runs one tinyasr transcription in its own process: `helper.js <model.tzf.gz> <input.wav> <output.json> [language]`.
// The C API is documented in include/tinyasr.h of https://github.com/dkaraush/tinyasr.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { parseWords, readWav, toTranscriptJson } from "./tinyasr-format";

import type { TinyAsrWord } from "./tinyasr-format";

type Engine = {
  memory: { buffer: ArrayBuffer };
  tinyasr_alloc(size: number): number;
  tinyasr_dealloc(pointer: number, size: number): void;
  tinyasr_load(asr: number, asrSize: number, vad: number, vadSize: number, error: number, errorSize: number): number;
  tinyasr_lang(models: number, index: number): number;
  tinyasr_file_new(models: number, language: number, beam: number, error: number, errorSize: number): number;
  tinyasr_file_push(file: number, samples: number, count: number): void;
  tinyasr_file_finish(file: number): void;
  tinyasr_file_next(file: number): number;
};

// The desktop tsconfig has no DOM lib, which is where TypeScript keeps the WebAssembly types.
const { WebAssembly } = globalThis as unknown as {
  WebAssembly: {
    Module: new (bytes: Uint8Array) => object;
    Instance: new (module: object, imports: object) => { exports: unknown };
  };
};

const ERROR_SIZE = 512;
const CHUNK_SAMPLES = 80_000;

function transcribe(modelPath: string, inputPath: string, requested?: string) {
  const module = new WebAssembly.Module(readFileSync(join(__dirname, "tinyasr.wasm")));
  const engine = new WebAssembly.Instance(module, { env: { now: () => performance.now() / 1000 } }).exports as Engine;

  // Growing the memory detaches old views, so every access takes a fresh one.
  const put = (bytes: Uint8Array) => {
    const pointer = engine.tinyasr_alloc(bytes.length);
    new Uint8Array(engine.memory.buffer).set(bytes, pointer);
    return pointer;
  };
  const text = (pointer: number) => {
    const memory = new Uint8Array(engine.memory.buffer);
    return Buffer.from(memory.subarray(pointer, memory.indexOf(0, pointer))).toString("utf8");
  };
  const error = put(new Uint8Array(ERROR_SIZE));
  const check = (pointer: number, fallback: string) => {
    if (!pointer) throw new Error(text(error) || fallback);
    return pointer;
  };

  const model = gunzipSync(readFileSync(modelPath));
  const vad = gunzipSync(readFileSync(join(__dirname, "silero_vad.onnx.gz")));
  const modelPointer = put(model);
  const vadPointer = put(vad);
  const models = check(engine.tinyasr_load(modelPointer, model.length, vadPointer, vad.length, error, ERROR_SIZE), "The tinyasr model could not be loaded.");
  engine.tinyasr_dealloc(modelPointer, model.length);
  engine.tinyasr_dealloc(vadPointer, vad.length);

  // tinyasr never guesses the language; a model's own language comes first in its list.
  const language = requested || text(engine.tinyasr_lang(models, 0));
  const file = check(engine.tinyasr_file_new(models, put(Buffer.from(`${language}\0`)), 0, error, ERROR_SIZE), "tinyasr could not start.");

  const words: TinyAsrWord[] = [];
  const drain = () => {
    for (let piece = engine.tinyasr_file_next(file); piece; piece = engine.tinyasr_file_next(file)) {
      words.push(...parseWords(text(piece)));
    }
  };
  const samples = readWav(readFileSync(inputPath));
  const buffer = engine.tinyasr_alloc(CHUNK_SAMPLES * 4);
  for (let offset = 0; offset < samples.length; offset += CHUNK_SAMPLES) {
    const chunk = Float32Array.from(samples.subarray(offset, offset + CHUNK_SAMPLES), (sample) => sample / 32_768);
    new Float32Array(engine.memory.buffer, buffer, chunk.length).set(chunk);
    engine.tinyasr_file_push(file, buffer, chunk.length);
    drain();
  }
  engine.tinyasr_file_finish(file);
  drain();
  return toTranscriptJson(words, language, samples.length / 16_000);
}

const [modelPath, inputPath, outputPath, language] = process.argv.slice(2);
try {
  if (!modelPath || !inputPath || !outputPath) throw new Error("Usage: helper.js <model> <input.wav> <output.json> [language]");
  writeFileSync(outputPath, JSON.stringify(transcribe(modelPath, inputPath, language)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
