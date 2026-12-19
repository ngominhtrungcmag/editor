import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import webConfig from "../../apps/web/vite.config";

const adapter = fileURLToPath(new URL("./html-paint.ts", import.meta.url));
const aacMuxer = fileURLToPath(new URL("./aac-mp4.ts", import.meta.url));
const audioAdapter = fileURLToPath(new URL("./offline-audio.ts", import.meta.url));
const smokeFixture = fileURLToPath(new URL("./smoke-fixture.ts", import.meta.url));
const patches = [
  {
    path: "/packages/reconciler/src/document.ts",
    from: "canvas.appendChild(root);",
    to: "mountHtmlPaint(canvas, root);",
    count: 2,
    imports: "mountHtmlPaint",
  },
  {
    path: "/packages/runtime/src/systems/playback.ts",
    from: "whenHtmlReady(root, computed.localTimeInSeconds[scene.id()] ?? 0)",
    to: "prepareHtmlPaint(root, computed.width[entity.id()]!, computed.height[entity.id()]!, () => whenHtmlReady(root, computed.localTimeInSeconds[scene.id()] ?? 0))",
    count: 1,
    imports: "prepareHtmlPaint",
  },
  {
    path: "/packages/runtime/src/systems/render.ts",
    from: "(ctx as DrawElementContext).drawElementImage(root, 0, 0, width, height);",
    to: "drawHtmlPaint(ctx, root, width, height, world.get(Mode)?.value === 'realtime');",
    count: 1,
    imports: "drawHtmlPaint",
  },
];

function desktopAdapter(smoke: boolean): Plugin {
  return {
    name: "orbital-tauri2",
    enforce: "pre",
    transform(source, id) {
      if (smoke && id.endsWith("/apps/web/src/lib/bootstrap.ts")) {
        const entry = 'await import("../index");';
        if (!source.includes(entry)) this.error("The Tauri 2 smoke fixture needs a bootstrap entry point.");
        return source.replace(entry, `${entry}
void import(${JSON.stringify(smokeFixture)}).then(
  ({ run }) => run().catch(() => console.error("orbital-smoke: run fixture failed (diagnostics unavailable)")),
  () => console.error("orbital-smoke: load fixture failed (module initialization rejected)"),
);`);
      }
      if (id.endsWith("/apps/web/src/components/unsupported-browser.tsx")) {
        const entry = "if (isServer) return true;";
        if (source.split(entry).length !== 2) this.error("The Tauri 2 browser gate needs updating.");
        return 'import { isTauriDesktop } from "@/lib/tauri-desktop";\n' +
          source.replace(entry, "if (isServer || isTauriDesktop()) return true;");
      }
      if (process.env.ORBITAL_TAURI2_CUTOVER !== "1" && id.endsWith("/apps/web/src/components/dashboard/mcp-view.tsx")) {
        const help = "~/.local/bin/diffusion --help";
        if (source.split(help).length !== 2) this.error("The Tauri 2 CLI help needs updating.");
        const command = smoke ? "orbital-smoke" : "orbital";
        return source.replace(help, `~/.local/bin/${command} --help`);
      }
      if (smoke && id.endsWith("/apps/web/src/pages/editor.tsx")) {
        const markers = [
          ["if (!result.ok) {", "editor synthetic compile failed"],
          ["applyBundle(result.code, discardEdits);", "editor mounted scene"],
          ["console.error('[projects] render failed:', error);", "editor synthetic scene mount failed"],
          ["console.error('[projects] load failed:', error);", "editor synthetic project load failed"],
        ];
        for (const [anchor, marker] of markers) {
          if (source.split(anchor).length !== 2) this.error("The smoke editor milestones need updating.");
          source = source.replace(anchor, `${anchor}\nconsole.info("orbital-smoke: ${marker}");`);
        }
        return source;
      }
      if (id.endsWith("/apps/web/src/context/render.ts")) {
        const anchors = ["let capture: Capture | undefined;", "    const encoder = await createEncoder", "      },\n    });\n\n    if (canceled)", "    capture?.dispose();"];
        if (anchors.some((anchor) => source.split(anchor).length !== 2)) {
          this.error("The Tauri 2 export capture setup needs updating.");
        }
        source = source
          .replace(anchors[0], `${anchors[0]}\n  let audioCapture: Capture | undefined;`)
          .replace(anchors[1], `    // Render audio on its own timeline before encoding the video frames.
    if (!audioOnly && config?.audio?.enabled !== false) {
      audioCapture = await createCapture(world, scene, { dir, frameRate: config?.video?.fps, mode: "offline-audio" });
      if (canceled) return { type: "canceled" };
    }
${anchors[1]}`)
          .replace(anchors[2], "      },\n    }, audioCapture?.world);\n\n    if (canceled)")
          .replace(anchors[3], `    audioCapture?.dispose();\n${anchors[3]}`);
        if (!smoke) return source;
        const markers = [
          ["capture = await createCapture", "export creating capture"],
          ["const encoder = await createEncoder", "export setting up encoder"],
          ["const result = await encoder.render();", "export encoder returned"],
          ['track("export_succeeded",', "export encoder succeeded"],
        ];
        for (const [anchor, marker] of markers) {
          if (source.split(anchor).length !== 2) this.error("The smoke encoder milestones need updating.");
          source = source.replace(anchor, `console.info("orbital-smoke: ${marker}");\n${anchor}`);
        }
        return source;
      }
      if (id.endsWith("/packages/encoder/src/encoder.ts")) {
        // The WKWebView app origin has no shared buffers. Keep the same
        // scene scheduling and feed audio to the muxer alongside video frames.
        const replaceRange = (value: string, from: string, to: string, replacement: string) => {
          const start = value.indexOf(from);
          const end = value.indexOf(to, start + from.length);
          if (start < 0 || end < 0) this.error("The Tauri 2 audio encoder adapter needs updating.");
          return value.slice(0, start) + replacement + value.slice(end);
        };
        let adapted = source.replace(
          "createEncoder(world: World, config: EncoderConfig)",
          "createEncoder(world: World, config: EncoderConfig, audioWorld = world)",
        );
        adapted = replaceRange(adapted, "\tconst offlineAudioCtx", "\t// Set up mediabunny output", `
  const offlineAudioCtx = audioEnabled
    ? new OfflineAudioContext(numberOfChannels, Math.ceil(totalFrames * sampleRate / frameRate), sampleRate)
    : undefined;
  const audioScene = audioWorld === world ? scene : captureScene(audioWorld);
  const startTimeline = (target: World, targetScene: Entity) => {
    const id = targetScene.id();
    setActive(target, targetScene);
    const clock = store(target, Computed);
    const playing = store(target, Playback);
    clock.localTimeInSeconds[id] = playheadStartSeconds;
    clock.localTime[id] = workareaStart;
    playing.playing[id] = true;
    playing.loop[id] = false;
    playing.speed[id] = 1;
  };
  startTimeline(world, scene);
  if (audioWorld !== world) {
    await warmupAssets(audioWorld);
    startTimeline(audioWorld, audioScene);
  }
  if (audioWorld !== world || !audioEnabled) world.add(Silent);
  if (offlineAudioCtx) {
    audioWorld.set(AudioEngine, { context: offlineAudioCtx });
    if (!audioScene.has(AudioPlayback)) audioScene.add(AudioPlayback);
    const offsets = store(audioWorld, AudioPlayback);
    offsets.contextOffsetInSeconds[audioScene.id()] = 0;
    offsets.timelineOffsetInSeconds[audioScene.id()] = playheadStartSeconds;
  }

`);
        adapted = replaceRange(adapted, "\t// Audio worklet streams", "\tconst emitProgress", `
  const audioClock = offlineAudioCtx
    ? offlineAudioStream(offlineAudioCtx, numberOfChannels, (chunk) => audioSource.add(chunk), aacMp4 ? AAC_BLOCK_FRAMES : undefined)
    : undefined;

  const tickFrame = async (target: World, id: number, timestamp: number) => {
    const playhead = playheadStartSeconds + timestamp;
    const clock = store(target, Computed);
    clock.localTimeInSeconds[id] = playhead;
    clock.localTime[id] = Math.round(playhead * frameRate);
    const time = target.get(Time)!;
    target.set(Time, { delta: frameDuration * 1000, now: time.now + frameDuration * 1000 });
    assetSystem(target);
    playbackSystem(target);
    await resolverSystem(target);
    motionSystem(target);
    normalizeSceneTransform(target, id);
  };

`);
        adapted = replaceRange(adapted, "\t\t\tlet audioRenderingDone", "\t\t\tfor (let frame", `
      if (audioClock) {
        for (let frame = 0; frame < totalFrames; frame++) {
          if (canceled) return { type: 'canceled' };
          await tickFrame(audioWorld, audioScene.id(), frame * frameDuration);
          await audioClock.advance((frame + 1) * frameDuration);
        }
        if (canceled) return { type: 'canceled' };
        await audioClock.complete();
      }

`);
        adapted = replaceRange(adapted, "\t\t\t\tconst playheadSeconds", "\t\t\t\tif (videoEnabled) {",
          "\t\t\t\tif (videoEnabled) await tickFrame(world, sceneId, timestamp);\n\n");
        adapted = replaceRange(adapted, "\t\t\t\tif (audioEnabled) {", "\t\t\t\temitProgress",
          "\t\t\t\tif (canceled) return { type: 'canceled' };\n\t\t\t\tawait audioClock?.writeThrough((frame + 1) * frameDuration);\n");
        adapted = replaceRange(adapted, "\t\t\tif (audioEnabled) {", "\t\t\tconsole.info('Finalizing file');",
          "\t\t\tif (canceled) return { type: 'canceled' };\n\t\t\tawait audioClock?.writeThrough(Infinity);\n\t\t\tif (canceled) return { type: 'canceled' };\n");
        adapted = replaceRange(adapted, "async function loadAudioWorklet", "function createThrottledCallback", "");
        adapted = adapted
          .replace("\tAudioSample,\n\tAudioSampleSource,", "\tAudioBufferSource,")
          .replace("AudioBus, AudioBusHandle,", "Silent,")
          .replace("\n\tconst playback = store(world, Playback);", "")
          .replace("new AudioSampleSource(", "new AudioBufferSource(")
          .replace("const buffer = await TargetBuffer.create(config.target);", `const aacMp4 = offlineAudioCtx && audioCodec === 'aac' &&
    [32000, 44100, 48000].includes(sampleRate) && (containerFormat === 'mp4' || containerFormat === 'mov')
    ? tauriAacMp4(containerFormat, config.target, sampleRate, offlineAudioCtx.length)
    : undefined;
  const buffer = await TargetBuffer.create(aacMp4?.target ?? config.target);`)
          .replace("const format = await createOutputFormat(buffer, config.format);",
            "const format = aacMp4?.format ?? await createOutputFormat(buffer, config.format);")
          .replace("data: await buffer.close(containerFormat),", `data: await buffer.close(containerFormat).then(
    (blob) => aacMp4 ? aacMp4.finish(blob) : blob),`)
          .replace("await output.start();", `await output.start();
      if (aacMp4) {
        await audioSource.add(offlineAudioCtx!.createBuffer(numberOfChannels, AAC_BLOCK_FRAMES, sampleRate));
      }`)
          .replace("await output.finalize();", "await output.finalize();\n\t\t\tif (canceled) return { type: 'canceled' };")
          .replace("\n\t\t\t\t\tAtomics.store(sharedUint32Array, 0, 2 ** 31 - 1);", "")
          .replace("error: e instanceof Error ? e : new Error('Unknown error'),\n\t\t\t};\n\t\t}",
            "error: e instanceof Error ? e : new Error('Unknown error'),\n\t\t\t};\n\t\t} finally {\n\t\t\taudioClock?.dispose();\n\t\t\tif (output.state === 'started') await output.cancel().catch(() => {});\n\t\t}");
        adapted = `import { offlineAudioStream } from ${JSON.stringify(audioAdapter)};\nimport { AAC_BLOCK_FRAMES, tauriAacMp4 } from ${JSON.stringify(aacMuxer)};\n${adapted}`;
        if (smoke) {
          const phases = [
            ["await output.start();", "starting output"],
            ["if (videoEnabled) await tickFrame(world, sceneId, timestamp);", "preparing frame"],
            ["renderSystem(world);", "drawing frame"],
            ["await videoSource.add(timestamp, frameDuration);", "encoding frame"],
            ["await audioClock.advance((frame + 1) * frameDuration);", "advancing audio"],
            ["await audioClock?.writeThrough(Infinity);", "encoding audio"],
            ["await output.finalize();", "finalizing output"],
          ];
          adapted = adapted.replace("const render = async (): Promise<ExportResult> => {",
            `const render = async (): Promise<ExportResult> => {
              let smokePhase = "initializing encoder";
              let phaseStarted = performance.now();
              const emitted = new Set<string>();
              const totals = new Map<string, number>();
              const phase = (label: string) => {
                const now = performance.now();
                const elapsed = (totals.get(smokePhase) ?? 0) + now - phaseStarted;
                if (elapsed >= 1000 && !emitted.has("slow " + smokePhase)) {
                  emitted.add("slow " + smokePhase);
                  console.info("orbital-smoke: export slow " + smokePhase);
                }
                totals.set(smokePhase, elapsed);
                smokePhase = label;
                phaseStarted = now;
                if (emitted.has(label)) return;
                emitted.add(label);
                console.info("orbital-smoke: export " + label);
              };
            `);
          for (const [anchor, phase] of phases) {
            if (adapted.split(anchor).length !== 2) this.error(`The smoke frame milestone needs updating: ${phase}.`);
            adapted = adapted.replace(anchor, `phase("${phase}");\n${anchor}`);
          }
          adapted = adapted.replace("await output.finalize();", 'await output.finalize();\nphase("returned output");');
          adapted = adapted.replace("} catch (e) {", `} catch (e) {
            const name = e instanceof Error ? e.name : "";
            const kind = ["TypeError", "EncodingError", "NotSupportedError", "InvalidStateError", "SecurityError", "OperationError"].includes(name) ? name : "Error";
            console.error("orbital-smoke: export failed while " + smokePhase);
            console.error("orbital-smoke: export encoder error type " + kind);
          `).replace("error: e instanceof Error ? e : new Error('Unknown error'),",
            'error: new Error("Synthetic export " + kind + " while " + smokePhase),');
        }
        return adapted;
      }
      if (smoke && id.endsWith("/apps/web/src/dapi/bridge.ts")) {
        const entry = 'const raw = error instanceof Error ? error.message : "The tool failed.";';
        if (source.split(entry).length !== 2) this.error("The smoke export diagnostic needs updating.");
        return source.replace(entry, `${entry}
      if (call.tool === "export") {
        const failure = /AudioWorklet|shared buffer|isolated renderer/i.test(raw) ? "audio setup unavailable"
          : /encode|encoder|codec|unsupported configuration/i.test(raw) ? "codec or encoder rejected settings"
          : /OfflineAudioContext|audio context/i.test(raw) ? "offline audio context unavailable"
          : /media transfer|4 MiB/i.test(raw) ? "output transfer rejected"
          : /HTML paint/i.test(raw) ? "HTML paint failed"
          : /invalid.*state/i.test(raw) ? "invalid renderer state"
          : /not supported/i.test(raw) ? "renderer API unsupported"
          : "unexpected renderer error";
        console.error("orbital-smoke: export " + failure);
      }`);
      }
      if (id.endsWith("/packages/runtime/src/media/html.ts")) {
        const ready = "return Promise.all(pending).then(() => nextRenderingUpdate());";
        if (source.split(ready).length !== 2) this.error("The Tauri 2 HTML readiness adapter needs updating.");
        // The SVG snapshot reads computed layout directly. It does not need
        // a compositor tick from a backgrounded WKWebView.
        return source.replace(ready, "return Promise.all(pending).then(() => {});");
      }
      const patch = patches.find(({ path }) => id.endsWith(path));
      if (!patch) return;
      if (source.split(patch.from).length !== patch.count + 1) {
        this.error(`The Tauri 2 HTML paint adapter needs updating for ${patch.path}`);
      }
      return `import { ${patch.imports} } from ${JSON.stringify(adapter)};\n`
        + source.replaceAll(patch.from, patch.to);
    },
    generateBundle() {
      const html = readFileSync(new URL("../../apps/desktop-tauri2/public/auth/tauri-callback.html", import.meta.url), "utf8");
      const script = readFileSync(new URL("../../apps/desktop-tauri2/public/auth/tauri-callback.js", import.meta.url), "utf8");
      for (const [flow, page, scheme] of [
        ["auth", "tauri-callback", "orbital-tauri2"],
        ["auth", "tauri2-callback", "orbital-tauri2"],
        ["checkout", "tauri2-callback", "orbital-tauri2"],
        ["auth", "tauri-cutover-callback", "diffusion"],
        ["checkout", "tauri-cutover-callback", "diffusion"],
      ]) {
        const source = html.replace("./tauri-callback.js", `./${page}.js`);
        this.emitFile({ type: "asset", fileName: `${flow}/${page}.html`, source: flow === "auth" ? source :
          source.replaceAll("Orbital Studio sign-in", "Orbital Studio checkout")
            .replace("This sign-in link is invalid or has expired.", "This checkout link is invalid or has expired.") });
        this.emitFile({ type: "asset", fileName: `${flow}/${page}.js`, source: script
          .replace('const scheme = "orbital-tauri2";', `const scheme = "${scheme}";`)
          .replace('const flow = "auth";', `const flow = "${flow}";`) });
      }
    },
    transformIndexHtml(html) {
      return html.replace('window.location.origin === "http://tauri.localhost"', 'window.location.href.startsWith("tauri://localhost/") || window.location.origin === "http://tauri.localhost"');
    },
  };
}

export function desktopConfig(smoke = false) {
  return defineConfig(async (env) =>
    mergeConfig(await webConfig(env), { plugins: [desktopAdapter(smoke)] }),
  );
}

export default desktopConfig();
