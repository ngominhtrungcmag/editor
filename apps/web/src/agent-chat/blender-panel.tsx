/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Blender tab: a one-time setup, then the project's 3D shots and, one step
// in, a shot with its preview, its renders and the way onto the timeline.
// The agent that writes the scenes answers here too, see blender-agent.tsx.

import { For, Match, Show, Switch, createEffect, createMemo, createResource, createSignal, on, onCleanup, type JSX } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { useWorld } from "@orbital/koota-solid";
import { toast } from "somoto";

import { MAIN_CHANNELS, type BlenderFilm, type BlenderQuality, type BlenderQueueAction, type BlenderRenderMode } from "@desktop-host/main-channels";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { useProject } from "@/context/project";
import { insertAssetsAtPlayhead } from "@/engine/asset-actions";
import { useSelection } from "@/engine/hooks/use-selection";
import { useLibrary } from "@/engine/library";
import { cx } from "@/lib/cva";
import { ElectronFileHandle } from "@/lib/electron-file-handle";
import { mainBridge } from "@/lib/ipc";

import { BlenderComposer, BlenderConversation, createBlenderAgent, type BlenderAgent } from "./blender-agent";
import { diagnoseBlenderRender } from "./blender-diagnostics";
import { getSelectedBlenderClips, importBlenderAsset, importedBlenderAssetPath, replaceBlenderClips } from "./blender-import";
import { BlenderMcpDialog } from "./blender-mcp-dialog";
import { BlenderTemplateGallery } from "./blender-templates";
import {
  QUALITIES,
  agentOpen,
  changePrompt,
  check,
  openFilm,
  openedFilms,
  progressOf,
  renderMode,
  runSetup,
  setOpenFilm,
  setOpenedFilms,
  setRenderMode,
  setSkillDir,
  setupError,
  setupStep,
  shownVersion,
  sizeLabel,
  statusOf,
  timeLeft,
} from "./blender-store";
import { relativeTime } from "./history-menu";
import { SidebarTabs } from "./sidebar-tabs";
import { ensureConnected } from "./store";

const POLL = 2000;

const failed = (title: string) => (error: Error) => void toast.error(title, { description: error.message });

export function BlenderPanel() {
  const project = useProject();
  ensureConnected();
  // Installs nothing: only looks at what this computer has.
  if (!check() && !setupError()) void runSetup("check");

  // Reconciled by folder, so a poll that changed nothing redraws nothing.
  const [films, setFilms] = createStore<{ list: BlenderFilm[] | null }>({ list: null });
  const extra = () => openedFilms()[project.id()] ?? [];
  const refresh = async () => {
    const projectDir = project.dir();
    if (!projectDir) return;
    const next = await mainBridge.call(MAIN_CHANNELS.BLENDER_FILMS, { projectDir, extra: extra() });
    if (projectDir === project.dir()) setFilms("list", reconcile(next, { key: "dir" }));
  };
  createEffect(on(() => [project.dir(), extra()], () => void refresh().catch(failed("Could not read the 3D shots"))));
  const timer = setInterval(() => void refresh().catch(() => {}), POLL);
  onCleanup(() => clearInterval(timer));

  const film = createMemo(() => films.list?.find((entry) => entry.dir === openFilm()[project.id()] && entry.found) ?? null);
  const show = (dir: string | null) => setOpenFilm({ ...openFilm(), [project.id()]: dir });

  const pickFilm = async (instead?: string) => {
    const dir = await mainBridge.call(MAIN_CHANNELS.PROJECTS_PICK_FOLDER, undefined);
    if (!dir) return;
    const others = extra().filter((entry) => entry !== instead && entry !== dir);
    const [found] = (await mainBridge.call(MAIN_CHANNELS.BLENDER_FILMS, { projectDir: project.dir(), extra: [dir] })).filter((entry) => entry.dir === dir);
    if (!found?.found) return void toast.error("That folder is not a Blender film", { description: "Choose the folder that holds cut.py and scenes." });
    setOpenedFilms({ ...openedFilms(), [project.id()]: [...others, dir] });
    await refresh();
    show(dir);
  };

  const recheck = async () => {
    await runSetup("check");
    if (check()?.ready) toast.success("Blender is ready", { description: check()!.checks.find((entry) => entry.name === "Blender")?.text });
  };

  const agent = createBlenderAgent({
    film,
    onCreated: async (dir) => {
      show(dir);
      await refresh();
    },
  });
  const [templates, setTemplates] = createSignal(false);
  const [queueOpen, setQueueOpen] = createSignal(false);
  const [mcpOpen, setMcpOpen] = createSignal(false);
  const queue = createMemo(() => (films.list ?? [])
    .filter((entry) => entry.found && (entry.job || entry.queue))
    .sort((a, b) => (a.queue ? a.queue.position ?? Number.MAX_SAFE_INTEGER : 0) - (b.queue ? b.queue.position ?? Number.MAX_SAFE_INTEGER : 0)));
  let panel: HTMLDivElement | undefined;
  const chooseTemplate = (prompt: string) => {
    agent.addExample(prompt);
    if (templates()) setTemplates(false);
    else panel?.querySelector<HTMLTextAreaElement>("[data-chat-composer]")?.focus();
  };
  const templatesDisabled = () => agent.blocked() !== null || agent.waiting();

  return (
    <div ref={panel} class="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="blender-panel">
      <div class="flex h-12 shrink-0 items-center border-y border-border px-4 [[data-platform=win32]_&]:border-t-0">
        <SidebarTabs />
        <DropdownMenu placement="bottom-end">
          <DropdownMenuTrigger
            as={(triggerProps: object) => (
              <Button variant="ghost" size="icon-square" class="ml-auto text-muted-foreground" aria-label="More" title="More" data-blender-menu-trigger {...triggerProps}>
                <Icon name="more-three-dots" />
              </Button>
            )}
          />
          <DropdownMenuPortal>
            <DropdownMenuContent class="w-52" onCloseAutoFocus={(event) => { if (mcpOpen()) event.preventDefault(); }}>
              <Show when={check()?.ready}>
                <Show when={film()}>
                  {(entry) => (
                    <DropdownMenuItem onSelect={() => void mainBridge.call(MAIN_CHANNELS.APP_SHOW_IN_FOLDER, { path: entry().dir })}>Show film folder</DropdownMenuItem>
                  )}
                </Show>
                <DropdownMenuItem onSelect={() => setQueueOpen(true)}>Render queue ({queue().length})</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => {
                  show(null);
                  setTemplates(true);
                }}>Browse templates</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void pickFilm().catch(failed("Could not open the film"))}>Open existing film folder…</DropdownMenuItem>
                <DropdownMenuItem disabled={setupStep() !== null} onSelect={() => void recheck()}>Check setup</DropdownMenuItem>
              </Show>
              <DropdownMenuItem onSelect={() => setMcpOpen(true)}>Blender MCP…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenu>
      </div>

      <Switch>
        <Match when={!check()?.ready && !(setupStep() === "check" && !check())}>
          <Scroll>
            <Setup />
          </Scroll>
        </Match>
        <Match when={film()}>
          {(entry) => (
            <Detail
              film={entry()}
              skillDir={check()?.skillDir ?? ""}
              onBack={() => show(null)}
              onRefresh={refresh}
              agent={agent}
            />
          )}
        </Match>
        <Match when={true}>
          <Scroll class="p-2">
            <Show when={check() && films.list} fallback={<Skeleton />}>
              {(list) => (
                <Show when={list().length > 0} fallback={<Empty onSelect={chooseTemplate} disabled={templatesDisabled()} />}>
                  <Show when={queue().length > 0}>
                    <Button variant="secondary" onClick={() => setQueueOpen(true)}>Render queue ({queue().length})</Button>
                  </Show>
                  <ul class="flex flex-col gap-1">
                    <For each={list()}>
                      {(entry) => <FilmRow film={entry} onOpen={() => show(entry.dir)} onLocate={() => void pickFilm(entry.dir).catch(failed("Could not open the film"))} />}
                    </For>
                  </ul>
                </Show>
              )}
            </Show>
          </Scroll>
          <div class="shrink-0 border-t border-border pt-4">
            <BlenderComposer agent={agent} placeholder="Describe a new 3D shot" />
          </div>
        </Match>
      </Switch>
      <BlenderMcpDialog open={mcpOpen()} onOpenChange={setMcpOpen} restoreFocus={() => panel?.querySelector<HTMLButtonElement>("[data-blender-menu-trigger]")?.focus()} />
      <Dialog open={templates()} onOpenChange={setTemplates}>
        <DialogPortal>
          <DialogContent class="gap-3 p-4" onCloseAutoFocus={(event) => {
            const composer = panel?.querySelector<HTMLTextAreaElement>("[data-chat-composer]:enabled");
            if (!composer) return;
            event.preventDefault();
            composer.focus();
          }}>
            <DialogTitle>3D shot templates</DialogTitle>
            <p class="text-xs text-muted-foreground">Choose a starting point and edit the brief before sending.</p>
            <div class="max-h-[65vh] overflow-y-auto">
              <BlenderTemplateGallery onSelect={chooseTemplate} disabled={templatesDisabled()} />
            </div>
          </DialogContent>
        </DialogPortal>
      </Dialog>
      <Dialog open={queueOpen()} onOpenChange={setQueueOpen}>
        <DialogPortal>
          <DialogContent class="gap-3 p-4">
            <DialogTitle>Project render queue</DialogTitle>
            <p class="text-xs text-muted-foreground">Orbital runs one render job at a time across all projects. Choose a shot to manage its job.</p>
            <Show when={queue().length > 0} fallback={<p class="text-xs text-muted-foreground">No active, queued or paused renders in this project.</p>}>
              <ul class="max-h-[65vh] overflow-y-auto">
                <For each={queue()}>{(entry) => (
                  <FilmRow film={entry} onOpen={() => { setQueueOpen(false); show(entry.dir); agent.open(entry.dir, false); }} />
                )}</For>
              </ul>
            </Show>
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </div>
  );
}

const Scroll = (props: { class?: string; children: JSX.Element }) => (
  <div class={cx("flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto", props.class ?? "p-4")}>{props.children}</div>
);

const Footer = (props: { children: JSX.Element }) => <div class="flex shrink-0 flex-col gap-3 border-t border-border p-4">{props.children}</div>;

const Spinner = () => (
  <span class="grid size-[25px] place-items-center">
    <span class="size-3 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground" />
  </span>
);

function Skeleton() {
  return (
    <div role="status" aria-label="Loading 3D shots" class="flex flex-col gap-1">
      <For each={[1, 2, 3, 4]}>
        {() => (
          <div class="flex items-center gap-2 p-2">
            <div class="h-9 w-16 animate-pulse rounded-sm bg-accent" />
            <div class="flex flex-1 flex-col gap-2">
              <div class="h-2 w-2/3 rounded-full bg-accent" />
              <div class="h-2 w-1/3 rounded-full bg-accent" />
            </div>
          </div>
        )}
      </For>
    </div>
  );
}

function Empty(props: { onSelect(prompt: string): void; disabled: boolean }) {
  return (
    <div class="flex flex-col gap-3 px-2 py-3">
      <div class="flex flex-col gap-1">
        <h2 class="text-xs font-450">Create your first 3D shot</h2>
        <p class="text-xs leading-4 text-muted-foreground">Describe a shot below or start from a template. You can edit the draft before sending.</p>
      </div>
      <BlenderTemplateGallery onSelect={props.onSelect} disabled={props.disabled} />
    </div>
  );
}

function AlertBox(props: { title: string; text: string; children: JSX.Element }) {
  return (
    <div role="alert" class="flex flex-col gap-2 rounded-md bg-destructive-accent p-3 text-xs">
      <div class="font-450 text-destructive-accent-foreground">{props.title}</div>
      <Show when={props.text}>
        <p class="leading-4 text-destructive-accent-foreground">{props.text}</p>
      </Show>
      <div class="flex flex-wrap gap-2 pt-1">{props.children}</div>
    </div>
  );
}

function ShowLog(props: { log: string }) {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>Show log</Button>
      <Dialog open={open()} onOpenChange={setOpen}>
        <DialogPortal>
          <DialogContent class="gap-3 p-4">
            <DialogTitle>Log</DialogTitle>
            <pre class="max-h-[60vh] select-text overflow-auto whitespace-pre-wrap break-words rounded-md bg-accent p-3 font-mono text-xs leading-4">{props.log}</pre>
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </>
  );
}

// --- setup ----------------------------------------------------------------

const INSTALL: Record<string, { title: string; size?: string; brew: string; site: string; url: string }> = {
  Blender: { title: "Blender 5.0 or newer", size: "About 1 GB", brew: "brew install --cask blender", site: "blender.org", url: "https://www.blender.org/download/" },
  ffmpeg: { title: "FFmpeg", brew: "brew install ffmpeg", site: "ffmpeg.org", url: "https://ffmpeg.org/download.html" },
};

function Setup() {
  const missing = () => check()?.checks.filter((entry) => entry.state === "missing") ?? [];

  const pickSkill = async () => {
    const dir = await mainBridge.call(MAIN_CHANNELS.PROJECTS_PICK_FOLDER, undefined);
    if (!dir) return;
    const result = await mainBridge.call(MAIN_CHANNELS.BLENDER_CHECK, { skillDir: dir });
    if (result.skillDir !== dir) return void toast.error("That folder is not the Blender skill", { description: "Choose the folder that holds SKILL.md." });
    setSkillDir(dir);
    await runSetup("check");
  };
  const OwnSkill = () => (
    <Button variant="ghost" class="w-full text-muted-foreground hover:text-foreground" onClick={() => void pickSkill().catch(failed("Could not use that folder"))}>Use a skill folder I already have</Button>
  );

  return (
    <Switch>
      <Match when={setupStep()}>
        {(step) => (
          <>
            <Heading title="Setting up" text="You can keep editing while this runs." />
            <ul class="flex flex-col gap-1" role="status">
              <Step state={step() === "skill" ? "now" : "done"} now="Downloading the skill…" done="Skill downloaded" later="" />
              <Step state={step() === "packages" ? "now" : step() === "check" ? "done" : "later"} now="Installing Python packages…" done="Python packages installed" later="Install Python packages" />
              <Step state={step() === "check" ? "now" : "later"} now="Checking Blender and FFmpeg…" done="" later="Check Blender and FFmpeg" />
            </ul>
          </>
        )}
      </Match>
      <Match when={setupError()}>
        {(error) => (
          <>
            <Heading title="Set up 3D shots" text="Render cloth, physics and realistic materials in Blender, then place the video on your timeline." />
            <AlertBox
              title={{ skill: "The skill could not be downloaded", packages: "The Python packages could not be installed", check: "This computer could not be checked" }[error().step]}
              text={{ skill: "Check your connection, then try again.", packages: "Check your connection and that Python 3 is installed, then try again.", check: "Check that Python 3 is installed, then try again." }[error().step]}
            >
              <Button onClick={() => void runSetup(error().step)}>Try again</Button>
              <ShowLog log={error().message} />
            </AlertBox>
            <OwnSkill />
          </>
        )}
      </Match>
      <Match when={missing().length > 0}>
        <Heading
          title={missing().length === 1 ? `${INSTALL[missing()[0]!.name] ? missing()[0]!.name.replace("ffmpeg", "FFmpeg") : missing()[0]!.name} is missing` : "Some parts are missing"}
          text={missing().length === 1 ? "Install it, then check again. Everything else is ready." : "Install them, then check again. Everything else is ready."}
        />
        <For each={missing()}>{(entry) => <MissingPart name={entry.name} fix={entry.fix} />}</For>
        <Button class="w-full" onClick={() => void runSetup("check")}>Check again</Button>
        <div class="flex flex-col gap-1">
          <div class="text-xs font-450">Ready</div>
          <ul class="flex flex-col">
            <Step state="done" now="" later="" done="Motion Graphics skill" />
            <For each={check()?.checks.filter((entry) => entry.state === "ok")}>
              {(entry) => <Step state="done" now="" later="" done={readyLabel(entry.name, entry.text)} />}
            </For>
          </ul>
        </div>
      </Match>
      <Match when={true}>
        <Heading title="Set up 3D shots" text="Render cloth, physics and realistic materials in Blender, then place the video on your timeline." />
        <div class="flex flex-col gap-2">
          <div class="text-xs font-450">This will download</div>
          <ul class="flex flex-col gap-1 text-xs leading-4 text-muted-foreground">
            <li>Blender Motion Graphics skill, from GitHub</li>
            <li>numpy, scipy and pillow, for Python</li>
          </ul>
          <p class="text-xs leading-4 text-muted-foreground">Blender and FFmpeg are only checked. You install those yourself.</p>
        </div>
        <div class="flex flex-col gap-2">
          <Button class="w-full" onClick={() => void runSetup("skill")}>Set up</Button>
          <OwnSkill />
        </div>
      </Match>
    </Switch>
  );
}

const readyLabel = (name: string, text: string): string => {
  if (name === "Python") return `Python ${text}`;
  if (name === "ffmpeg") return "FFmpeg";
  if (name === "Blender") return `Blender ${text.split(" at ")[0]}`;
  if (name === "Memory") return `${text} memory`;
  return text.split(";")[0]!;
};

const Heading = (props: { title: string; text: string }) => (
  <div class="flex flex-col gap-1">
    <h1 class="text-xl font-450">{props.title}</h1>
    <p class="text-xs leading-4 text-muted-foreground">{props.text}</p>
  </div>
);

function Step(props: { state: "now" | "done" | "later"; now: string; done: string; later: string }) {
  return (
    <Switch>
      <Match when={props.state === "now"}>
        <li class="flex h-7 items-center gap-1 text-xs font-450"><Spinner />{props.now}</li>
      </Match>
      <Match when={props.state === "done"}>
        <li class="flex min-h-7 items-center gap-1 text-xs"><Icon name="confirm-check" class="shrink-0 text-muted-foreground" />{props.done}</li>
      </Match>
      <Match when={props.state === "later"}>
        <li class="flex h-7 items-center pl-[29px] text-xs text-muted-foreground">{props.later}</li>
      </Match>
    </Switch>
  );
}

function MissingPart(props: { name: string; fix: string }) {
  const install = () => INSTALL[props.name];
  const command = () => (window.desktop?.platform === "darwin" ? install()?.brew : undefined);
  return (
    <div class="flex flex-col gap-3 rounded-md bg-accent p-3 text-xs">
      <div class="flex items-center gap-1 font-450">
        <Icon name="alert-warning" class="shrink-0 text-foreground dark:text-meter-yellow" />
        {install()?.title ?? props.name}
        <Show when={install()?.size}>
          <span class="ml-auto font-normal text-muted-foreground">{install()!.size}</span>
        </Show>
      </div>
      <Show when={command()}>
        {(text) => (
          <div class="flex items-center gap-1 rounded-md bg-background py-1 pl-2 pr-1">
            <code class="min-w-0 flex-1 truncate font-mono text-xs">{text()}</code>
            <Button variant="ghost" size="icon-square" class="text-muted-foreground" aria-label="Copy command" title="Copy command" onClick={() => void navigator.clipboard.writeText(text()).then(() => toast.success("Command copied"))}>
              <Icon name="copy" />
            </Button>
          </div>
        )}
      </Show>
      <Show when={install()} fallback={
        <Show when={props.name === "Python parts"} fallback={<p class="leading-4 text-muted-foreground">{props.fix}</p>}>
          <Button variant="secondary" class="w-full" onClick={() => void runSetup("packages")}>Install packages</Button>
        </Show>
      }>
        {(part) => (
          <Button variant="secondary" class="w-full" onClick={() => void mainBridge.call(MAIN_CHANNELS.APP_OPEN_EXTERNAL, { url: part().url })}>
            <Icon name="external-link" />Open {part().site}
          </Button>
        )}
      </Show>
    </div>
  );
}

// --- the list ---------------------------------------------------------------

function FilmRow(props: { film: BlenderFilm; onOpen(): void; onLocate?(): void }) {
  const status = () => statusOf(props.film);
  const thumb = () => {
    const shown = shownVersion(props.film);
    return props.film.found && shown ? props.film.versions[shown] : null;
  };
  return (
    <li class="flex items-center rounded-md">
      <button
        type="button"
        class="flex min-w-0 flex-1 items-center gap-2 rounded-md p-2 text-left text-xs enabled:hover:bg-secondary-hover focus-ring"
        disabled={!props.film.found}
        onClick={() => props.onOpen()}
      >
        <Show
          when={thumb()}
          fallback={
            <span class="grid h-9 w-16 shrink-0 place-items-center rounded-sm bg-accent text-muted-foreground">
              <Icon name={props.film.found ? "video" : "alert-warning"} />
            </span>
          }
        >
          {(version) => <FilmVideo path={version().path!} at={version().updatedAt} still class="h-9 w-16 shrink-0 rounded-sm bg-accent object-cover" />}
        </Show>
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="truncate font-450" title={props.film.name}>{props.film.name}</span>
          <span class="flex gap-2 text-muted-foreground">
            <span class={cx(status().warn && "text-foreground dark:text-meter-yellow")}>{status().text}</span>
            <Show when={props.film.updatedAt > 0}>
              <span class="ml-auto">{relativeTime(props.film.updatedAt)}</span>
            </Show>
          </span>
        </span>
      </button>
      <Show when={!props.film.found && props.onLocate}>
        <span class="pr-2">
          <Button variant="secondary" onClick={() => props.onLocate?.()}>Locate</Button>
        </span>
      </Show>
    </li>
  );
}

/** A rendered film from disk. `at` is when it was written: a new render is a new file under the same path. */
function FilmVideo(props: { path: string; at: number; start?: number; still?: boolean; class?: string; ref?: (element: HTMLVideoElement) => void; onTime?: (video: HTMLVideoElement) => void; onPlaying?: (playing: boolean) => void; controls?: boolean }) {
  const [file] = createResource(
    () => `${props.at}|${props.path}`,
    () => new ElectronFileHandle(props.path).getFile(),
  );
  const url = createMemo(() => {
    const source = !file.error && file();
    if (!source) return;
    const src = URL.createObjectURL(source);
    onCleanup(() => URL.revokeObjectURL(src));
    return src;
  });
  return (
    <video
      ref={(element) => props.ref?.(element)}
      src={url()}
      class={props.class}
      preload={props.still ? "metadata" : "auto"}
      muted={props.still}
      controls={props.controls}
      playsinline
      aria-hidden={props.still ? "true" : undefined}
      onLoadedMetadata={(event) => {
        // The opening picture is often black; a third of the way in shows the shot.
        if (props.still) event.currentTarget.currentTime = event.currentTarget.duration / 3;
        else if (props.start && Number.isFinite(event.currentTarget.duration)) event.currentTarget.currentTime = Math.min(props.start, event.currentTarget.duration);
        props.onTime?.(event.currentTarget);
      }}
      onTimeUpdate={(event) => props.onTime?.(event.currentTarget)}
      onPlay={() => props.onPlaying?.(true)}
      onPause={() => props.onPlaying?.(false)}
    />
  );
}

// --- one shot ----------------------------------------------------------------

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function Detail(props: { film: BlenderFilm; skillDir: string; onBack(): void; onRefresh(): Promise<void>; agent: BlenderAgent }) {
  const project = useProject();
  const world = useWorld();
  const library = useLibrary();
  const selection = useSelection();
  const [busy, setBusy] = createSignal(false);

  const act = (title: string, run: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    run().then(props.onRefresh).catch(failed(title)).finally(() => setBusy(false));
  };
  const render = (quality: BlenderQuality, mode: BlenderRenderMode = renderMode()) =>
    act("Could not queue the render", () => mainBridge.call(MAIN_CHANNELS.BLENDER_RENDER, { dir: props.film.dir, skillDir: props.skillDir, quality, mode }));
  const queueAction = (action: BlenderQueueAction) =>
    act(`Could not ${action} the render`, () => mainBridge.call(MAIN_CHANNELS.BLENDER_QUEUE_ACTION, { dir: props.film.dir, action }));
  const reveal = () => void mainBridge.call(MAIN_CHANNELS.APP_SHOW_IN_FOLDER, { path: props.film.dir }).catch(failed("Could not show the Blender source folder"));
  const eligibleClips = createMemo(() => {
    const lib = library();
    return lib ? getSelectedBlenderClips(world, lib, props.film.importedAssets, selection.nodes()) : [];
  });
  const applyFinal = (update = false) => {
    const dir = props.film.dir;
    const imported = props.film.importedAssets ?? [];
    const clips = update ? eligibleClips() : [];
    const projectDir = project.dir();
    const lib = library();
    act(update ? "Could not update the selected clips" : "Could not add the shot", async () => {
      if (!lib || !projectDir) throw new Error("The project's assets are not loaded yet.");
      if (update && !clips.length) throw new Error("Select a clip from this Blender shot first.");
      const src = importedBlenderAssetPath(await mainBridge.call(MAIN_CHANNELS.BLENDER_ADD, { dir, projectDir }));
      if (!src) throw new Error("Orbital could not read the imported render path.");
      const asset = await importBlenderAsset(lib, src);
      if (library() !== lib || project.dir() !== projectDir) throw new Error("The project changed while the render was being imported.");
      if (!update) return insertAssetsAtPlayhead(world, [asset]);
      const count = replaceBlenderClips(world, lib, clips, asset, [...imported, src]);
      if (count) toast.success(count === 1 ? "Clip updated" : `${count} clips updated`);
      else toast("The selected clips already use this final render.");
    });
  };

  const talking = () => agentOpen()[props.film.dir] ?? false;
  const [selected, select] = createSignal<BlenderQuality>();
  let compareAt = 0;
  // Follow newly completed renders, but keep the user's choice across progress polls.
  const best = createMemo(() => shownVersion(props.film));
  createEffect(on([() => props.film.dir, best], () => {
    compareAt = 0;
    select(undefined);
  }));
  const shown = createMemo(() => shownVersion(props.film, selected()));
  const fresh = (quality: BlenderQuality) => props.film.versions[quality].path !== null && !props.film.versions[quality].stale;
  const versionState = (quality: BlenderQuality) => {
    if (props.film.queue?.quality === quality) return props.film.queue.state === "paused" ? "Paused" : "Queued";
    if (props.film.job?.quality === quality) return "Rendering";
    if (props.film.error?.quality === quality) return "Stopped";
    const version = props.film.versions[quality];
    return !version.path ? "Not rendered" : version.stale ? "Outdated" : "Ready";
  };

  return (
    <>
      <div class="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2">
        <Button variant="ghost" size="icon-square" class="text-muted-foreground hover:text-foreground" aria-label="All 3D shots" title="All 3D shots" onClick={() => props.onBack()}>
          <Icon name="arrow-left" />
        </Button>
        <h1 class="min-w-0 truncate text-xs font-450" title={props.film.name}>{props.film.name}</h1>
        <div class="ml-auto flex shrink-0 items-center gap-3 px-2" role="tablist" aria-label="Shot or agent">
          <For each={[false, true]}>
            {(agentTab) => (
              <button
                type="button"
                role="tab"
                aria-selected={talking() === agentTab}
                class={cx("flex items-center gap-1.5 rounded-sm text-xs font-450 transition-colors focus-ring", talking() === agentTab ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
                onClick={() => props.agent.open(props.film.dir, agentTab)}
              >
                {agentTab ? "Agent" : "Shot"}
                <Show when={agentTab && props.agent.running()}>
                  <span class="size-1.5 rounded-full bg-primary" role="img" aria-label={props.agent.waiting() ? "Waiting for your answer" : "Working"} title={props.agent.waiting() ? "Waiting for your answer" : "Working"} />
                </Show>
              </button>
            )}
          </For>
        </div>
      </div>

      <Show when={talking()}>
        <BlenderConversation agent={props.agent} />
      </Show>
      <Show when={!talking()}>
        <Scroll>
          <Show
            keyed
            when={shown()}
            fallback={
              <div class="flex aspect-video w-full shrink-0 flex-col items-center justify-center gap-1 rounded-md bg-accent text-center">
                <Icon name="video" class="text-muted-foreground" />
                <div class="text-xs font-450">No preview yet</div>
                <p class="px-6 text-xs leading-4 text-muted-foreground">
                  <Show when={props.film.shots > 0} fallback="The agent has not written the shots yet.">The agent has written {props.film.shots} {props.film.shots === 1 ? "shot" : "shots"}.</Show>
                </p>
              </div>
            }
          >
            {(quality) => (
              <Preview
                name={`${props.film.name} · ${QUALITIES.find((q) => q.id === quality)!.label}`}
                path={props.film.versions[quality].path!}
                at={props.film.versions[quality].updatedAt}
                start={compareAt}
                onPosition={(seconds) => (compareAt = seconds)}
              />
            )}
          </Show>
          <Show when={shown() && props.film.versions[shown()!].stale}>
            <p class="text-xs text-muted-foreground" role="status">This version predates the latest changes.</p>
          </Show>
          <div class="flex flex-col gap-2">
            <div class="flex items-center justify-between text-xs">
              <h2 class="font-450">Versions</h2>
              <Show when={props.film.shots > 0}>
                <span class="text-muted-foreground">{props.film.shots} {props.film.shots === 1 ? "shot" : "shots"}, {props.film.seconds} s</span>
              </Show>
            </div>
            <ul class="flex flex-col gap-1">
              <For each={QUALITIES}>
                {(quality) => {
                  const current = () => shown() === quality.id;
                  return (
                    <li>
                      <button
                        type="button"
                        class={cx("flex h-7 w-full items-center gap-2 rounded-md px-2 text-xs focus-ring enabled:cursor-pointer enabled:hover:bg-accent", current() && "bg-tertiary text-tertiary-foreground")}
                        disabled={!props.film.versions[quality.id].path}
                        aria-pressed={current()}
                        onClick={() => select(quality.id)}
                      >
                        <span class="font-450">{quality.label}</span>
                        <span class={cx("tabular-nums", !current() && "text-muted-foreground")}>{sizeLabel(props.film.size, quality.edge)}</span>
                        <span class={cx("ml-auto tabular-nums", !current() && versionState(quality.id) !== "Ready" && "text-muted-foreground")}>{versionState(quality.id)}</span>
                      </button>
                    </li>
                  );
                }}
              </For>
            </ul>
          </div>
          <div class="flex flex-col gap-2 border-t border-border pt-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <label class="text-xs font-450">
                Render mode
                <select class="ml-2 rounded-md border border-border bg-background px-2 py-1 text-xs focus-ring" value={renderMode()} onChange={(event) => setRenderMode(event.currentTarget.value as BlenderRenderMode)}>
                  <option value="auto">Auto</option>
                  <option value="low-load">Low load</option>
                  <option value="cpu">CPU (Cycles)</option>
                </select>
              </label>
              <Button variant="ghost" onClick={reveal}>Show source folder</Button>
            </div>
            <p class="text-xs leading-4 text-muted-foreground">
              {renderMode() === "cpu" ? "Uses CPU for Cycles and one Blender process. Eevee still uses the graphics device." : renderMode() === "low-load" ? "Uses one Blender process to leave more resources for editing." : "Blender chooses the device and how many frames to render in parallel."} Applies to new jobs.
            </p>
          </div>
        </Scroll>

        <Footer>
          <Switch>
            <Match when={props.film.queue}>
              {(entry) => (
                <div class="flex flex-col gap-2 text-xs">
                  <span role="status" class="font-450">
                    {entry().state === "paused" ? "Render paused" : `Queued${entry().position ? ` · #${entry().position}` : ""}`} · {QUALITIES.find((quality) => quality.id === entry().quality)?.label}
                  </span>
                  <span class="text-muted-foreground">{entry().state === "paused" ? "Completed frames are kept. Resume to put this render back in the queue." : "This render starts when Blender is free."}</span>
                  <div class="flex flex-wrap gap-2">
                    <Show when={entry().state === "paused"} fallback={<Button variant="secondary" disabled={busy()} onClick={() => queueAction("pause")}>Pause</Button>}>
                      <Button disabled={busy()} onClick={() => queueAction("resume")}>Resume</Button>
                    </Show>
                    <Button variant="ghost" disabled={busy()} onClick={() => queueAction("cancel")}>Cancel</Button>
                  </div>
                </div>
              )}
            </Match>
            <Match when={props.film.job}>
              {(job) => (
                <div class="flex w-full min-w-0 flex-col gap-2 text-xs">
                  <div class="flex items-center gap-2">
                    <span class="font-450" role="status">Rendering {QUALITIES.find((entry) => entry.id === job().quality)!.label.toLowerCase()}</span>
                    <span class="ml-auto tabular-nums">{progressOf(props.film)}%</span>
                  </div>
                  <div role="progressbar" aria-label="Render progress" aria-valuenow={progressOf(props.film)} aria-valuemin="0" aria-valuemax="100" class="h-1.5 w-full overflow-hidden rounded-full bg-primary/20">
                    <div class="h-full bg-primary transition-[width]" style={{ width: `${progressOf(props.film)}%` }} />
                  </div>
                  <div class="flex items-center gap-2">
                    <span class="tabular-nums text-muted-foreground">
                      <Show when={job().secondsLeft !== null}>{timeLeft(job().secondsLeft!)}, </Show>
                      {props.film.versions[job().quality].done} of {props.film.versions[job().quality].total} frames
                    </span>
                    <Button variant="secondary" class="ml-auto" disabled={busy()} onClick={() => queueAction("pause")}>Pause</Button>
                    <Button variant="ghost" disabled={busy()} onClick={() => queueAction("cancel")}>Cancel</Button>
                  </div>
                </div>
              )}
            </Match>
            <Match when={props.film.error}>
              {(error) => {
                const kept = () => props.film.versions[error().quality].done;
                const diagnostic = createMemo(() => diagnoseBlenderRender(error()));
                return (
                  <AlertBox
                    title={diagnostic().title}
                    text={`${diagnostic().advice}${kept() > 0 ? ` ${kept()} finished frames are kept.` : ""}`}
                  >
                    <Button disabled={busy()} onClick={() => render(error().quality)}>{kept() > 0 ? "Resume render" : "Render again"}</Button>
                    <Show when={diagnostic().cpuRetry}>
                      <Button variant="secondary" disabled={busy()} onClick={() => render(error().quality, "cpu")}>Retry (CPU for Cycles)</Button>
                    </Show>
                    <Button variant="secondary" disabled={busy() || props.agent.running()} onClick={() => act("Could not ask the agent", () => props.agent.ask(props.film.dir, changePrompt(`The Blender render failed. Find out why and fix it.\n\n${(error().log || error().message).slice(-1500)}`, props.film.dir, props.skillDir), []))}>Ask agent to fix</Button>
                    <ShowLog log={error().log || error().message} />
                  </AlertBox>
                );
              }}
            </Match>
            <Match when={fresh("full")}>
              <div class="flex flex-col gap-2">
                <Show when={(props.film.importedAssets?.length ?? 0) > 0}>
                  <Button disabled={busy() || !eligibleClips().length} onClick={() => applyFinal(true)}>Update selected clips</Button>
                  <Show when={!eligibleClips().length}>
                    <p class="text-xs text-muted-foreground">Select a timeline clip from this shot to update its render in place.</p>
                  </Show>
                </Show>
                <Button variant={eligibleClips().length ? "secondary" : "default"} disabled={busy()} onClick={() => applyFinal()}>Add final to timeline</Button>
              </div>
            </Match>
            <Match when={fresh("small") || fresh("glance")}>
              <div class="flex w-full gap-2">
                <Show when={!fresh("small")}>
                  <Button variant="secondary" class="flex-1" disabled={busy()} onClick={() => render("small")}>Render sharp preview</Button>
                </Show>
                <Button class="flex-1" disabled={busy()} onClick={() => render("full")}>Render final</Button>
              </div>
            </Match>
            <Match when={true}>
              <div class="flex flex-wrap gap-2">
                <Button class="flex-1" disabled={busy() || props.film.shots === 0} onClick={() => render("glance")}>Render quick preview</Button>
                <Show when={props.film.versions.full.path && props.film.shots > 0}>
                  <Button variant="secondary" class="flex-1" disabled={busy()} onClick={() => render("full")}>Render new final</Button>
                </Show>
              </div>
            </Match>
          </Switch>
        </Footer>
      </Show>
      <BlenderComposer agent={props.agent} placeholder="Describe a change" />
    </>
  );
}

function Preview(props: { name: string; path: string; at: number; start: number; onPosition(seconds: number): void }) {
  let video: HTMLVideoElement | undefined;
  const [playing, setPlaying] = createSignal(false);
  const [time, setTime] = createSignal({ now: 0, length: 0 });
  const [large, setLarge] = createSignal(false);
  const toggle = () => (video?.paused ? void video.play() : video?.pause());
  const overlay = "grid place-items-center bg-overlay text-white transition hover:bg-neutral-700 focus-ring";
  return (
    <div class="group/preview relative aspect-video w-full shrink-0 overflow-hidden rounded-md bg-accent">
      <FilmVideo
        path={props.path}
        at={props.at}
        class="size-full object-contain"
        start={props.start}
        ref={(element) => (video = element)}
        onTime={(element) => {
          props.onPosition(element.currentTime);
          setTime({ now: element.currentTime, length: element.duration || 0 });
        }}
        onPlaying={setPlaying}
      />
      <button
        type="button"
        aria-label={playing() ? "Pause preview" : "Play preview"}
        class={cx(overlay, "absolute left-1/2 top-1/2 size-10 -translate-x-1/2 -translate-y-1/2 rounded-full", playing() && "opacity-0 focus-visible:opacity-100 group-hover/preview:opacity-100")}
        onClick={toggle}
      >
        <Icon name={playing() ? "controls-pause" : "controls-play"} />
      </button>
      <div class="absolute bottom-2 left-2 right-11 flex h-7 items-center gap-2 rounded-sm bg-overlay px-2 text-xs tabular-nums text-white">
        <span>{clock(time().now)}</span>
        <input
          type="range" aria-label="Seek preview" class="min-w-0 flex-1 cursor-pointer accent-white focus-ring"
          min={0} max={time().length} step="any" value={time().now} disabled={!time().length}
          onInput={(event) => {
            if (!video) return;
            video.currentTime = event.currentTarget.valueAsNumber;
            props.onPosition(video.currentTime);
          }}
        />
        <span>{clock(time().length)}</span>
      </div>
      <button type="button" aria-label="Open larger" title="Open larger" class={cx(overlay, "absolute bottom-2 right-2 size-7 rounded-md")} onClick={() => { video?.pause(); setLarge(true); }}>
        <Icon name="arrow-scale" />
      </button>
      <Dialog open={large()} onOpenChange={setLarge}>
        <DialogPortal>
          <DialogContent class="gap-3 p-4 sm:max-w-5xl">
            <DialogTitle class="pr-8 leading-4">{props.name}</DialogTitle>
            <FilmVideo path={props.path} at={props.at} start={time().now} controls class="max-h-[75vh] w-full rounded-md bg-accent" />
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </div>
  );
}
