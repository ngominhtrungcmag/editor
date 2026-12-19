/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Offline Web Audio processes 128 sample frames at a time. Pause at those
// boundaries so the scene can schedule its next batch before audio advances.
const RENDER_QUANTUM = 128;
const CHUNK_FRAMES = 4096;

export function offlineAudioStream(
  context: OfflineAudioContext,
  channels: number,
  write: (buffer: AudioBuffer) => Promise<void>,
  packetFrames?: number,
) {
  let rendering: Promise<AudioBuffer> | undefined;
  let rejectPause: ((error: unknown) => void) | undefined;
  let scheduled = 0;
  let written = 0;
  let mix: AudioBuffer | undefined;

  const resume = () => {
    if (rendering) return context.state === "suspended" ? context.resume() : Promise.resolve();
    rendering = context.startRendering();
    void rendering.then(
      () => rejectPause?.(new Error("Offline audio ended before the scheduled pause.")),
      (error: unknown) => rejectPause?.(error),
    );
    return Promise.resolve();
  };

  return {
    async advance(seconds: number): Promise<void> {
      const end = Math.floor(Math.min(seconds * context.sampleRate, context.length - 1) / RENDER_QUANTUM) * RENDER_QUANTUM;
      if (end <= scheduled) return;
      // Schedule a pause before rendering so the next scene frame can update
      // its audio graph before WebKit advances again.
      const paused = new Promise<void>((resolve, reject) => {
        rejectPause = reject;
        void context.suspend((end - 0.5) / context.sampleRate).then(resolve, reject);
      });
      try {
        await Promise.all([paused, resume()]);
        if (Math.round(context.currentTime * context.sampleRate) !== end) {
          throw new Error("Offline audio paused at an unexpected sample frame.");
        }
        scheduled = end;
      } finally {
        rejectPause = undefined;
      }
    },
    async complete(): Promise<void> {
      await resume();
      mix = await rendering!;
    },
    async writeThrough(seconds: number): Promise<void> {
      if (!mix) throw new Error("Offline audio has not finished rendering.");
      let end = Math.min(mix.length, Math.floor(seconds * context.sampleRate));
      if (packetFrames && Number.isFinite(seconds)) end -= end % packetFrames;
      while (written < end) {
        const frames = Math.min(packetFrames ?? CHUNK_FRAMES, end - written);
        const chunk = context.createBuffer(channels, frames, context.sampleRate);
        for (let channel = 0; channel < channels; channel++) {
          chunk.copyToChannel(mix.getChannelData(channel).subarray(written, written + frames), channel);
        }
        await write(chunk);
        written += frames;
      }
    },
    dispose(): void {
      mix = undefined;
      if (rendering && context.state === "suspended") void context.resume().catch(() => {});
    },
  };
}
