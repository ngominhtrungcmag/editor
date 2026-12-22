import { For } from 'solid-js'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cx } from '@/lib/cva'

import { VIDEO_FORMATS, VIDEO_STYLES, VIDEO_WORKFLOWS, type VideoSkillSelection } from './video-skills'

type VideoSkillPickerProps = {
  value: VideoSkillSelection
  onChange(value: VideoSkillSelection): void
}

export function VideoSkillPicker(props: VideoSkillPickerProps) {
  const workflowLabel = () => VIDEO_WORKFLOWS.find((item) => item.id === props.value.workflow)?.label ?? 'Video workflow'
  const styleLabel = () => VIDEO_STYLES.find((item) => item.id === props.value.style)?.label ?? 'Style'
  const formatLabel = () => VIDEO_FORMATS.find((item) => item.id === props.value.format)?.label ?? 'Format'
  return (
    <div class="flex min-w-0 items-center gap-1">
      <DropdownMenu placement="top-start">
        <DropdownMenuTrigger as={Button} variant="ghost" class="h-7 max-w-36 min-w-0 truncate px-1.5 text-[11px] text-muted-foreground hover:bg-muted" aria-label="Choose video workflow">
          {workflowLabel()}
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent class="w-64">
            <For each={VIDEO_WORKFLOWS}>{(item) => (
              <DropdownMenuItem onSelect={() => props.onChange({ ...props.value, workflow: item.id })} class={cx(props.value.workflow === item.id && 'bg-muted')}>
                <span class="min-w-0"><span class="block truncate">{item.label}</span><span class="block truncate text-[10px] text-muted-foreground">{item.description}</span></span>
              </DropdownMenuItem>
            )}</For>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
      <DropdownMenu placement="top-start">
        <DropdownMenuTrigger as={Button} variant="ghost" class="h-7 max-w-28 min-w-0 truncate px-1.5 text-[11px] text-muted-foreground hover:bg-muted" aria-label="Choose video style">
          {styleLabel()}
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent class="w-56">
            <For each={VIDEO_STYLES}>{(item) => (
              <DropdownMenuItem onSelect={() => props.onChange({ ...props.value, style: item.id })} class={cx(props.value.style === item.id && 'bg-muted')}>
                <span class="min-w-0"><span class="block truncate">{item.label}</span><span class="block truncate text-[10px] text-muted-foreground">{item.description}</span></span>
              </DropdownMenuItem>
            )}</For>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
      <DropdownMenu placement="top-start">
        <DropdownMenuTrigger as={Button} variant="ghost" class="h-7 max-w-24 min-w-0 truncate px-1.5 text-[11px] text-muted-foreground hover:bg-muted" aria-label="Choose video format">
          {formatLabel()}
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent class="w-56">
            <For each={VIDEO_FORMATS}>{(item) => (
              <DropdownMenuItem onSelect={() => props.onChange({ ...props.value, format: item.id })} class={cx(props.value.format === item.id && 'bg-muted')}>
                <span class="min-w-0"><span class="block truncate">{item.label}</span><span class="block truncate text-[10px] text-muted-foreground">{item.description}</span></span>
              </DropdownMenuItem>
            )}</For>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
    </div>
  )
}
