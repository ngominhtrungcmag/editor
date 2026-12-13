// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const siblingWrite = 'sibling.entity.set(ItemIndex, { value: index++ });'
const skipEqual = `const value = index++;
			if (sibling.entity.get(ItemIndex)?.value !== value) sibling.entity.set(ItemIndex, { value });`
const count = (key) => `globalThis.mountProbe.count('${key}');`
const counter = (marker, key) => [marker, marker + '\n' + count(key)]

const counters = {
  'reconciler/src/mount.ts': [
    ['collectInspect(() => evaluate(code))', "globalThis.mountProbe.time('evaluate', () => collectInspect(() => evaluate(code)))"],
    ['const document = createRuntimeDocument(world);', "const document = globalThis.mountProbe.time('document', () => createRuntimeDocument(world));"],
    ['dispose = renderProject(component, document);', "dispose = globalThis.mountProbe.time('render', () => renderProject(component, document));"],
    ['dispose();\n\t\t\tdocument.dispose();', "globalThis.mountProbe.time('solid.dispose', dispose);\n\t\t\tglobalThis.mountProbe.time('document.dispose', () => document.dispose());"],
  ],
  'reconciler/src/document.ts': [
    counter('public setProperty(node: SceneNode, name: string, value: unknown): void {', 'propUpdates'),
    counter('public insertNode(parent: SceneNode, node: SceneNode, anchor?: SceneNode): void {', 'insertions'),
    [siblingWrite, count('indexSets') + `\nif (sibling.entity.get(ItemIndex)?.value === index) ${count('equalIndexSets')}\n` + siblingWrite],
  ],
  'reconciler/src/renderer.ts': [
    ['  effect,\n', ''],
    ['} = renderer;', `} = renderer;
export const effect: typeof renderer.effect = (fn, value) => {
  ${count('effectRegistrations')}
  return renderer.effect((previous) => {
    ${count('effectRuns')}
    return fn(previous);
  }, value);
};`],
  ],
  'runtime/src/actions/entities.ts': [counter('export function createEntity(world: World): Entity {', 'entityCreations')],
  'runtime/src/actions/hierarchy.ts': [counter('export function appendChild(world: World, entity: Entity, parent: Entity): void {', 'attachments')],
  'runtime/src/world/observers.ts': [
    counter("subs.push(world.onAdd(ChildOf('*'), (child, parent) => {\n\t\trebuildCaches(world, child, parent);", 'attachObservers'),
    counter("subs.push(world.onRemove(ChildOf('*'), (child, parent) => {", 'detachObservers'),
    counter('subs.push(world.onChange(ItemIndex, (entity) => {', 'indexObservers'),
  ],
  'runtime/src/queries/hierarchy.ts': [counter('tree.push(entity);', 'treeVisits')],
  'runtime/src/actions/cache.ts': [
    counter('if (parent === null || isStage(parent)) return;', 'cacheRebuilds'),
    ['const collect = (match:', "globalThis.mountProbe.count('cacheChildrenScanned', children.length);\n\tconst collect = (match:"],
  ],
  'runtime/src/utils/sort.ts': [counter('export function sortByItemIndex(a: Entity, b: Entity): number {', 'indexComparisons')],
}

export function mountProbe(mode) {
  const edits = mode === 'skip-equal' ? { 'reconciler/src/document.ts': [[siblingWrite, skipEqual]] } : counters
  return {
    name: 'mount-' + mode,
    setup(build) {
      const applied = new Set()
      build.onLoad({ filter: /\/packages\/(reconciler|runtime)\/src\/.*\.ts$/ }, async ({ path }) => {
        const file = path.split('/packages/').at(-1)
        if (!Object.hasOwn(edits, file)) return
        let contents = await readFile(path, 'utf8')
        for (const [before, after] of edits[file]) {
          assert.equal(contents.split(before).length, 2, `expected one probe site in ${file}: ${before}`)
          contents = contents.replace(before, after)
        }
        applied.add(file)
        return { contents, loader: 'ts' }
      })
      build.onEnd(({ errors }) => {
        if (!errors.length) assert.deepEqual([...applied].sort(), Object.keys(edits).sort())
      })
    },
  }
}
