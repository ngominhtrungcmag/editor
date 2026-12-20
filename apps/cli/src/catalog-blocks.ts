/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { RegistryBlockMetadata } from "./registry";

export const P2_CATALOG_CATEGORIES = [
  "lower-third",
  "title-card",
  "captions",
  "transition",
  "chart",
] as const;

const LOWER_THIRD_BASIC_SOURCE = `import { createMemo } from 'solid-js';
import '@orbital/jsx';

export type LowerThirdBasicProps = {
  name: string;
  role: string;
  accentColor?: string;
  frame?: number;
  startFrame?: number;
  durationInFrames?: number;
};

export function LowerThirdBasic(props: LowerThirdBasicProps) {
  const start = () => props.startFrame ?? 0;
  const duration = () => props.durationInFrames ?? 90;
  const localFrame = createMemo(() => Math.max(0, (props.frame ?? 0) - start()));
  const enterProgress = createMemo(() => Math.min(1, localFrame() / 12));
  const opacity = createMemo(() => (localFrame() < duration() ? enterProgress() : 0));

  return (
    <sequence start={start()} duration={duration()}>
      <layout x={80} y={860} opacity={opacity()}>
        <rect width={8} height={76} fill={props.accentColor ?? '#6E56CF'} />
        <text x={24} y={8} fontSize={36} fontWeight={700} fill="#FFFFFF">
          {props.name}
        </text>
        <text x={24} y={50} fontSize={22} fontWeight={400} fill="#CBD5E1">
          {props.role}
        </text>
      </layout>
    </sequence>
  );
}
`;

const LOWER_THIRD_BASIC_PREVIEW = `import '@orbital/jsx';
import { LowerThirdBasic } from './lower-third-basic';

export function LowerThirdBasicPreview(props: { frame?: number }) {
  return (
    <layout width={1920} height={1080} background="#0F172A">
      <LowerThirdBasic
        name="Speaker Name"
        role="Title / Organization"
        accentColor="#6E56CF"
        frame={props.frame ?? 30}
        startFrame={0}
        durationInFrames={90}
      />
    </layout>
  );
}
`;

const TITLE_CARD_BASIC_SOURCE = `import { createMemo } from 'solid-js';
import '@orbital/jsx';

export type TitleCardBasicProps = {
  title: string;
  subtitle?: string;
  backgroundColor?: string;
  accentColor?: string;
  frame?: number;
  durationInFrames?: number;
};

export function TitleCardBasic(props: TitleCardBasicProps) {
  const duration = () => props.durationInFrames ?? 90;
  const localFrame = createMemo(() => Math.max(0, props.frame ?? 0));
  const progress = createMemo(() => Math.min(1, localFrame() / 15));

  return (
    <sequence start={0} duration={duration()}>
      <layout width={1920} height={1080} background={props.backgroundColor ?? '#0F172A'} opacity={progress()}>
        <rect x={160} y={420} width={96} height={6} fill={props.accentColor ?? '#6E56CF'} />
        <text x={160} y={456} fontSize={72} fontWeight={700} fill="#F8FAFC">
          {props.title}
        </text>
        {props.subtitle ? (
          <text x={160} y={548} fontSize={32} fontWeight={400} fill="#94A3B8">
            {props.subtitle}
          </text>
        ) : null}
      </layout>
    </sequence>
  );
}
`;

const TITLE_CARD_BASIC_PREVIEW = `import '@orbital/jsx';
import { TitleCardBasic } from './title-card-basic';

export function TitleCardBasicPreview(props: { frame?: number }) {
  return (
    <TitleCardBasic
      title="Opening Title"
      subtitle="Scene 01"
      backgroundColor="#0F172A"
      accentColor="#6E56CF"
      frame={props.frame ?? 24}
      durationInFrames={90}
    />
  );
}
`;

const CAPTIONS_KARAOKE_SOURCE = `import { For, createMemo } from 'solid-js';
import '@orbital/jsx';

export type KaraokeWord = {
  word: string;
  startFrame: number;
  endFrame: number;
};

export type CaptionsKaraokeProps = {
  words: KaraokeWord[];
  accentColor?: string;
  textColor?: string;
  frame?: number;
  durationInFrames?: number;
};

export function CaptionsKaraoke(props: CaptionsKaraokeProps) {
  const frame = createMemo(() => Math.max(0, props.frame ?? 0));
  const duration = () => props.durationInFrames ?? 120;

  return (
    <sequence start={0} duration={duration()}>
      <layout x={192} y={880} width={1536} height={100}>
        <For each={props.words}>
          {(item, idx) => {
            const isActive = () => frame() >= item.startFrame && frame() < item.endFrame;
            return (
              <text
                x={idx() * 140}
                y={0}
                fontSize={40}
                fontWeight={700}
                fill={isActive() ? (props.accentColor ?? '#6E56CF') : (props.textColor ?? '#F8FAFC')}
              >
                {item.word}
              </text>
            );
          }}
        </For>
      </layout>
    </sequence>
  );
}
`;

const CAPTIONS_KARAOKE_PREVIEW = `import '@orbital/jsx';
import { CaptionsKaraoke } from './captions-karaoke';

export function CaptionsKaraokePreview(props: { frame?: number }) {
  return (
    <layout width={1920} height={1080} background="#0F172A">
      <CaptionsKaraoke
        words={[
          { word: 'Build', startFrame: 0, endFrame: 30 },
          { word: 'precise', startFrame: 30, endFrame: 60 },
          { word: 'video', startFrame: 60, endFrame: 90 },
          { word: 'frames', startFrame: 90, endFrame: 120 },
        ]}
        frame={props.frame ?? 45}
        durationInFrames={120}
      />
    </layout>
  );
}
`;

const TRANSITION_WIPE_SOURCE = `import { createMemo } from 'solid-js';
import '@orbital/jsx';

export type TransitionWipeProps = {
  direction?: 'left' | 'right';
  color?: string;
  frame?: number;
  startFrame?: number;
  durationInFrames?: number;
};

export function TransitionWipe(props: TransitionWipeProps) {
  const start = () => props.startFrame ?? 0;
  const duration = () => Math.max(1, props.durationInFrames ?? 30);
  const progress = createMemo(() => {
    const local = Math.max(0, (props.frame ?? 0) - start());
    return Math.min(1, local / duration());
  });
  const width = createMemo(() => Math.round(1920 * progress()));
  const x = createMemo(() => (props.direction === 'right' ? 1920 - width() : 0));

  return (
    <sequence start={start()} duration={duration()}>
      <rect x={x()} y={0} width={width()} height={1080} fill={props.color ?? '#6E56CF'} />
    </sequence>
  );
}
`;

const TRANSITION_WIPE_PREVIEW = `import '@orbital/jsx';
import { TransitionWipe } from './transition-wipe';

export function TransitionWipePreview(props: { frame?: number }) {
  return (
    <layout width={1920} height={1080} background="#0F172A">
      <TransitionWipe
        direction="left"
        color="#6E56CF"
        frame={props.frame ?? 15}
        startFrame={0}
        durationInFrames={30}
      />
    </layout>
  );
}
`;

const CHART_BAR_ANIMATED_SOURCE = `import { For, createMemo } from 'solid-js';
import '@orbital/jsx';

export type ChartBarDatum = {
  label: string;
  value: number;
};

export type ChartBarAnimatedProps = {
  bars: ChartBarDatum[];
  maxValue?: number;
  accentColor?: string;
  frame?: number;
  durationInFrames?: number;
};

export function ChartBarAnimated(props: ChartBarAnimatedProps) {
  const duration = () => props.durationInFrames ?? 120;
  const growProgress = createMemo(() => Math.min(1, Math.max(0, (props.frame ?? 0) / 36)));
  const maxVal = createMemo(() =>
    Math.max(1, props.maxValue ?? Math.max(...props.bars.map((b) => b.value), 1)),
  );

  return (
    <sequence start={0} duration={duration()}>
      <layout x={240} y={220} width={1440} height={640}>
        <For each={props.bars}>
          {(bar, idx) => {
            const barHeight = () => Math.round((bar.value / maxVal()) * 480 * growProgress());
            const x = () => idx() * 220;
            const y = () => 520 - barHeight();
            return (
              <layout x={x()} y={0}>
                <rect x={0} y={y()} width={120} height={barHeight()} fill={props.accentColor ?? '#6E56CF'} />
                <text x={0} y={550} fontSize={24} fontWeight={600} fill="#F8FAFC">
                  {bar.label}
                </text>
              </layout>
            );
          }}
        </For>
      </layout>
    </sequence>
  );
}
`;

const CHART_BAR_ANIMATED_PREVIEW = `import '@orbital/jsx';
import { ChartBarAnimated } from './chart-bar-animated';

export function ChartBarAnimatedPreview(props: { frame?: number }) {
  return (
    <layout width={1920} height={1080} background="#0F172A">
      <ChartBarAnimated
        bars={[
          { label: 'Q1', value: 42 },
          { label: 'Q2', value: 68 },
          { label: 'Q3', value: 84 },
          { label: 'Q4', value: 96 },
        ]}
        maxValue={100}
        accentColor="#6E56CF"
        frame={props.frame ?? 40}
        durationInFrames={120}
      />
    </layout>
  );
}
`;

export const P2_CATALOG_BLOCKS: RegistryBlockMetadata[] = [
  {
    id: "lower-third-basic",
    name: "Lower Third Basic",
    category: "lower-third",
    version: "1.0.0",
    description: "Frame-driven lower third with accent bar, speaker name, and role.",
    tags: ["lower-third", "text", "overlay", "speaker"],
    files: [
      { relativePath: "lower-third-basic.tsx", content: LOWER_THIRD_BASIC_SOURCE },
      { relativePath: "lower-third-basic.preview.tsx", content: LOWER_THIRD_BASIC_PREVIEW },
    ],
    defaultProps: {
      name: "Speaker Name",
      role: "Title / Organization",
      accentColor: "#6E56CF",
      startFrame: 0,
      durationInFrames: 90,
    },
    preview: {
      width: 1920,
      height: 1080,
      fps: 30,
      durationInFrames: 90,
      sampleFrame: 30,
    },
    fixtureRender: {
      compositionId: "LowerThirdBasicPreview",
      representativeFrames: [0, 30, 89],
      width: 1280,
      height: 720,
    },
  },
  {
    id: "title-card-basic",
    name: "Title Card Basic",
    category: "title-card",
    version: "1.0.0",
    description: "Full-frame title card with accent rule, headline, and subtitle.",
    tags: ["title", "intro", "card", "typography"],
    files: [
      { relativePath: "title-card-basic.tsx", content: TITLE_CARD_BASIC_SOURCE },
      { relativePath: "title-card-basic.preview.tsx", content: TITLE_CARD_BASIC_PREVIEW },
    ],
    defaultProps: {
      title: "Opening Title",
      subtitle: "Scene 01",
      backgroundColor: "#0F172A",
      accentColor: "#6E56CF",
      durationInFrames: 90,
    },
    preview: {
      width: 1920,
      height: 1080,
      fps: 30,
      durationInFrames: 90,
      sampleFrame: 24,
    },
    fixtureRender: {
      compositionId: "TitleCardBasicPreview",
      representativeFrames: [0, 24, 89],
      width: 1280,
      height: 720,
    },
  },
  {
    id: "captions-karaoke",
    name: "Captions Karaoke",
    category: "captions",
    version: "1.0.0",
    description: "Word-timed karaoke caption highlight synchronized to integer frame intervals.",
    tags: ["captions", "karaoke", "subtitles", "words"],
    files: [
      { relativePath: "captions-karaoke.tsx", content: CAPTIONS_KARAOKE_SOURCE },
      { relativePath: "captions-karaoke.preview.tsx", content: CAPTIONS_KARAOKE_PREVIEW },
    ],
    defaultProps: {
      words: [
        { word: "Build", startFrame: 0, endFrame: 30 },
        { word: "precise", startFrame: 30, endFrame: 60 },
        { word: "video", startFrame: 60, endFrame: 90 },
        { word: "frames", startFrame: 90, endFrame: 120 },
      ],
      accentColor: "#6E56CF",
      textColor: "#F8FAFC",
      durationInFrames: 120,
    },
    preview: {
      width: 1920,
      height: 1080,
      fps: 30,
      durationInFrames: 120,
      sampleFrame: 45,
    },
    fixtureRender: {
      compositionId: "CaptionsKaraokePreview",
      representativeFrames: [0, 45, 90],
      width: 1280,
      height: 720,
    },
  },
  {
    id: "transition-wipe",
    name: "Transition Wipe",
    category: "transition",
    version: "1.0.0",
    description: "Frame-driven directional wipe transition with configurable color and duration.",
    tags: ["transition", "wipe", "cut", "motion"],
    files: [
      { relativePath: "transition-wipe.tsx", content: TRANSITION_WIPE_SOURCE },
      { relativePath: "transition-wipe.preview.tsx", content: TRANSITION_WIPE_PREVIEW },
    ],
    defaultProps: {
      direction: "left",
      color: "#6E56CF",
      startFrame: 0,
      durationInFrames: 30,
    },
    preview: {
      width: 1920,
      height: 1080,
      fps: 30,
      durationInFrames: 30,
      sampleFrame: 15,
    },
    fixtureRender: {
      compositionId: "TransitionWipePreview",
      representativeFrames: [0, 15, 29],
      width: 1280,
      height: 720,
    },
  },
  {
    id: "chart-bar-animated",
    name: "Chart Bar Animated",
    category: "chart",
    version: "1.0.0",
    description: "Frame-driven animated vertical bar chart for quarterly or metric callouts.",
    tags: ["chart", "bar", "data", "analytics"],
    files: [
      { relativePath: "chart-bar-animated.tsx", content: CHART_BAR_ANIMATED_SOURCE },
      { relativePath: "chart-bar-animated.preview.tsx", content: CHART_BAR_ANIMATED_PREVIEW },
    ],
    defaultProps: {
      bars: [
        { label: "Q1", value: 42 },
        { label: "Q2", value: 68 },
        { label: "Q3", value: 84 },
        { label: "Q4", value: 96 },
      ],
      maxValue: 100,
      accentColor: "#6E56CF",
      durationInFrames: 120,
    },
    preview: {
      width: 1920,
      height: 1080,
      fps: 30,
      durationInFrames: 120,
      sampleFrame: 40,
    },
    fixtureRender: {
      compositionId: "ChartBarAnimatedPreview",
      representativeFrames: [0, 40, 110],
      width: 1280,
      height: 720,
    },
  },
];
