import { For, Match, Show, Switch, createSignal, type JSX } from 'solid-js'

import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Popover, PopoverContent, PopoverPortal, PopoverTrigger } from '@/components/ui/popover'
import { cx } from '@/lib/cva'

import {
  VIDEO_FORMATS,
  VIDEO_LENGTHS,
  VIDEO_STYLES,
  VIDEO_WORKFLOWS,
  videoSkillSummary,
  type VideoFormat,
  type VideoSkillSelection,
  type VideoSource,
  type VideoWorkflow,
} from './video-skills'
import { VideoStyleThumb } from './video-style-thumb'

type ActiveWorkflow = Exclude<VideoWorkflow, 'none'>

const WORKFLOW_ICONS: Record<ActiveWorkflow, string> = {
  'code-to-film': 'html-small',
  'product-launch': 'ai-generate',
  'faceless-explainer': 'info',
  'talking-head-recut': 'user',
  'motion-graphics': 'variants',
  'social-short': 'captions',
}

const FORMAT_ICONS: Record<VideoFormat, string> = {
  '16:9': 'aspect-ratio-16-9',
  '9:16': 'aspect-ratio-9-16',
  '1:1': 'aspect-ratio-1-1',
  '4:5': 'aspect-ratio-3-4',
}

const SOURCES: Array<{ id: VideoSource; label: string; icon: string }> = [
  { id: 'project', label: 'Project', icon: 'navigation.folder' },
  { id: 'website', label: 'Website', icon: 'external-link' },
  { id: 'files', label: 'Files', icon: 'attachment' },
]

type VideoSkillPickerProps = {
  value: VideoSkillSelection
  onChange(value: VideoSkillSelection): void
  /** Opens the composer's file picker, for the Files source. */
  onPickFiles(): void
  /** The composer box: the panel opens above it, at its width. */
  anchor: () => HTMLElement | undefined
  /** Height at the top of the window the panel must leave clear, as a CSS length. */
  clearTop?: string
}

/** The optional video setup: a quiet button when off, a removable summary chip when on. */
export function VideoSkillPicker(props: VideoSkillPickerProps) {
  const [open, setOpen] = createSignal(false)
  // The type a first choice of style, format, length or source turns on.
  let lastWorkflow: ActiveWorkflow = 'product-launch'

  const active = () => props.value.workflow !== 'none'
  // Opening the panel changes nothing; the first choice in it turns setup on.
  const update = (change: Partial<VideoSkillSelection>) =>
    props.onChange({ ...props.value, workflow: active() ? props.value.workflow : lastWorkflow, ...change })
  const turnOff = () => {
    if (props.value.workflow !== 'none') lastWorkflow = props.value.workflow
    setOpen(false)
    update({ workflow: 'none' })
  }

  return (
    <Popover open={open()} onOpenChange={setOpen} anchorRef={props.anchor} placement="top" gutter={8}>
      <div class={cx('flex h-7 max-w-full min-w-0 self-start rounded-md', active() && 'bg-secondary')}>
        <PopoverTrigger
          as={Button}
          variant="ghost"
          class={cx('min-w-0 shrink gap-1 pl-1', active() ? 'rounded-r-none pr-1 text-foreground hover:bg-secondary-hover' : 'text-muted-foreground')}
          aria-label={active() ? `Edit video setup: ${videoSkillSummary(props.value)}` : 'Video setup'}
          title={active() ? videoSkillSummary(props.value) : undefined}
        >
          <Icon name="video" class="size-5" />
          <span class="min-w-0 truncate">{active() ? videoSkillSummary(props.value) : 'Video setup'}</span>
        </PopoverTrigger>
        <Show when={active()}>
          <Button
            variant="ghost"
            size="icon-square"
            class="rounded-l-none text-muted-foreground hover:bg-secondary-hover hover:text-foreground"
            aria-label="Turn off video setup"
            title="Turn off video setup"
            onClick={turnOff}
          >
            <Icon name="close-remove-small" class="size-5" />
          </Button>
        </Show>
      </div>
      <PopoverPortal>
        <PopoverContent
          aria-label="Video setup"
          style={{ "max-height": `calc(var(--kb-popper-content-available-height) - ${props.clearTop ?? "0px"})` }}
          class="flex w-(--kb-popper-anchor-width) flex-col rounded-xl border-border-input p-0 shadow-[0px_4px_12px_8px_rgba(0,0,0,0.12),0px_12px_16px_0px_rgba(0,0,0,0.16)]"
          // The editor's shortcuts must not read keys pressed here.
          onKeyDown={(event: KeyboardEvent) => event.key !== 'Escape' && event.key !== 'Tab' && event.stopPropagation()}
          onKeyUp={(event: KeyboardEvent) => event.stopPropagation()}
        >
          <div class="flex h-10 shrink-0 items-center justify-between pr-1.5 pl-3">
            <h2 class="text-[12px] font-450">Video setup</h2>
            <Button variant="ghost" size="icon-square" class="text-muted-foreground" aria-label="Close" onClick={() => setOpen(false)}>
              <Icon name="close-remove" />
            </Button>
          </div>
          {/* The home composer is wider than the chat column: more columns there, so the panel stays short. */}
          <div class="@container flex min-h-0 flex-col gap-3 overflow-y-auto px-3 pb-3">
            <Field label="Type">
              <div class="grid grid-cols-2 gap-1 @md:grid-cols-3">
                <For each={VIDEO_WORKFLOWS}>
                  {(item) => (
                    <Choice selected={props.value.workflow === item.id} onSelect={() => update({ workflow: item.id })} title={item.description} class="flex h-7 items-center gap-1 rounded-md pr-2 pl-1 text-left">
                      <Icon name={WORKFLOW_ICONS[item.id]} class="size-5" />
                      <span class="min-w-0 truncate">{item.label}</span>
                    </Choice>
                  )}
                </For>
              </div>
            </Field>
            <Field label="Style">
              <div class="grid grid-cols-3 gap-1 @md:grid-cols-6">
                <For each={VIDEO_STYLES}>
                  {(item) => (
                    <Choice selected={active() && props.value.style === item.id} onSelect={() => update({ style: item.id })} title={`${item.label}: ${item.description}`} class="flex flex-col gap-1 rounded-md p-1 text-left">
                      <VideoStyleThumb style={item.id} />
                      <span class="block w-full truncate px-0.5">{item.label}</span>
                    </Choice>
                  )}
                </For>
              </div>
            </Field>
            <Field label="Format">
              <div class="grid grid-cols-4 gap-1 rounded-lg bg-secondary p-1">
                <For each={VIDEO_FORMATS}>
                  {(item) => (
                    <Choice selected={active() && props.value.format === item.id} onSelect={() => update({ format: item.id })} title={`${item.label}: ${item.description}`} class="flex h-6 items-center justify-center gap-1 rounded">
                      <Icon name={FORMAT_ICONS[item.id]} class="size-5" />
                      {item.id}
                    </Choice>
                  )}
                </For>
              </div>
            </Field>
            <Field label="Length">
              <div class="grid grid-cols-4 gap-1 rounded-lg bg-secondary p-1">
                <For each={VIDEO_LENGTHS}>
                  {(item) => (
                    <Choice selected={active() && props.value.length === item.id} onSelect={() => update({ length: item.id })} class="flex h-6 items-center justify-center rounded">
                      {item.label}
                    </Choice>
                  )}
                </For>
              </div>
            </Field>
            <Field label="Source">
              <div class="grid grid-cols-3 gap-1">
                <For each={SOURCES}>
                  {(item) => (
                    <Choice selected={active() && props.value.source === item.id} onSelect={() => update({ source: item.id })} class="flex h-7 items-center justify-center gap-1 rounded-md px-1.5">
                      <Icon name={item.icon} class="size-5" />
                      <span class="min-w-0 truncate">{item.label}</span>
                    </Choice>
                  )}
                </For>
              </div>
              <Switch>
                <Match when={active() && props.value.source === 'website'}>
                  <input
                    type="url"
                    name="video-source-url"
                    aria-label="Website URL"
                    placeholder="https://…"
                    value={props.value.sourceUrl}
                    onInput={(event) => update({ sourceUrl: event.currentTarget.value })}
                    class="h-7 w-full shrink-0 rounded-md border border-border-input bg-input px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
                  />
                </Match>
                <Match when={active() && props.value.source === 'files'}>
                  <Button variant="secondary" class="w-full" onClick={() => props.onPickFiles()}>
                    Choose files
                  </Button>
                </Match>
              </Switch>
            </Field>
          </div>
          <div class="flex shrink-0 justify-between border-t border-border-strong p-2">
            <Button variant="ghost" class="text-muted-foreground" onClick={turnOff}>
              Use plain prompt
            </Button>
            <Button onClick={() => setOpen(false)}>Done</Button>
          </div>
        </PopoverContent>
      </PopoverPortal>
    </Popover>
  )
}

function Field(props: { label: string; children: JSX.Element }) {
  return (
    <div role="group" aria-label={props.label} class="flex flex-col gap-1.5">
      <h3 class="text-xs font-450 text-muted-foreground">{props.label}</h3>
      {props.children}
    </div>
  )
}

function Choice(props: { selected: boolean; onSelect(): void; class: string; title?: string; children: JSX.Element }) {
  return (
    <button
      type="button"
      aria-pressed={props.selected}
      title={props.title}
      onClick={() => props.onSelect()}
      class={cx('min-w-0 text-xs focus-ring', props.selected ? 'bg-tertiary text-tertiary-foreground' : 'text-foreground hover:bg-secondary-hover', props.class)}
    >
      {props.children}
    </button>
  )
}
