// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'

// Each anchor must occur exactly once in the frozen TS graph.
const points = {
  'apps/web/src/engine/timeline/drag.ts': [
    ['function earliestDraggedStart(world: World): number {', 'earliestDraggedStart'],
    ['const snap = findSnapDelta(world, resolution, offset);', 'snapRequests'],
  ],
  'apps/web/src/engine/timeline/snapping.ts': [
    ['for (const edge of edges) {', 'snapEdgePairs'],
    ['found.push(child);', 'snapTreeVisits'],
  ],
  'apps/web/src/engine/timeline/layout.ts': [
    ['export function getNodeHeight(node: TimelineNode): number {', 'rowHeightReads'],
  ],
  'packages/runtime/src/systems/transform.ts': [
    ['if (local) computeLocalMatrix(world, entity);', 'hierarchyVisits'],
    ['if (group) {\n\t\tcomputeGroupBounds(world, entity);', 'groupBounds'],
  ],
  'packages/runtime/src/systems/motion.ts': [
    ['for (const track of keyframeTracks) {', 'motionTrackSamples'],
    ['resetAnimatedValues(world, entity);', 'motionResets'],
  ],
  'packages/runtime/src/systems/playback.ts': [
    ['for (const tick of world.get(Tickers) ?? []) tick();', 'tickerPasses'],
    ['function updateVisibility(world: World, scene: Entity, entity: Entity): void {', 'visibilityVisits'],
  ],
  'packages/reconciler/src/document.ts': [
    ['public setProperty(node: SceneNode, name: string, value: unknown): void {', 'propertyWrites'],
  ],
  'apps/web/src/engine/silence/detect.ts': [
    ['const frames = Math.floor(samples.length / channels);', 'envelopeBlocks'],
    ['this.expected = timestamp + frames / rate;', 'envelopeFrames', 'frames'],
  ],
  'packages/assets/src/derive/waveform-worker.ts': [
    ['for (let peak = from; peak < to; peak++) {', 'waveformBuckets'],
    ['const ratio = frames / Math.max(1, to - from);', 'waveformFrames', 'frames'],
  ],
}

// The probe bundle is separate from release and from allocation/CPU sampling.
export function instrument(file, contents) {
  for (const [anchor, name, amount] of points[file] ?? []) {
    assert.equal(contents.split(anchor).length, 2, 'profile anchor: ' + file + ' / ' + anchor)
    const call = 'globalThis.m2Count?.(' + JSON.stringify(name) + (amount ? ', ' + amount : '') + ');'
    contents = contents.replace(anchor, anchor + '\n' + call)
  }
  return contents
}
