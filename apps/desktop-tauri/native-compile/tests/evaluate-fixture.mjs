/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import * as solid from 'solid-js';
import * as store from 'solid-js/store';
import { evaluate } from '../../../../packages/reconciler/src/evaluate';
import { JSX_RUNTIME } from '../../../../packages/reconciler/src/runtime';
import { collectInspect } from '../../../../packages/reconciler/src/inspect';
import { renderProject } from '../../../../packages/reconciler/src/renderer';

function document() {
  function createElement(tag) {
    return { tag, props: {}, children: [] };
  }
  function removeNode(parent, node) {
    parent.children.splice(parent.children.indexOf(node), 1);
    node.parent = undefined;
  }
  return {
    stage: createElement('root'),
    createElement,
    createTextNode: text => ({ text: String(text) }),
    replaceText: (node, text) => { node.text = text; },
    isTextNode: node => Object.hasOwn(node, 'text'),
    setProperty(node, name, value) {
      node.props[name] = value;
      if (name === 'innerHTML') node.input = value === '<input>' ? { value: '' } : undefined;
    },
    insertNode(parent, node, anchor) {
      if (node === anchor) return;
      if (node.parent) removeNode(node.parent, node);
      const index = anchor == null ? parent.children.length : parent.children.indexOf(anchor);
      assert.ok(index >= 0);
      parent.children.splice(index, 0, node);
      node.parent = parent;
    },
    removeNode,
    getParentNode: node => node.parent,
    getFirstChild: node => node.children[0],
    getNextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1],
  };
}
function snapshot(node) {
  if (Object.hasOwn(node, 'text')) return node.text;
  return [node.tag, { ...node.props }, node.children.map(snapshot)];
}
function find(node, id) {
  if (node.props?.__source === id || node.props?.id === id) return node;
  for (const child of node.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
}

export async function exercise(code) {
  const modules = { 'solid-js': solid, 'solid-js/store': store, '@diffusionstudio/jsx': JSX_RUNTIME };
  const module = { exports: {} };
  assert.equal(typeof evaluate(code), 'function');
  const { entries } = collectInspect(() => new Function('require', 'module', 'exports', code)(id => {
    assert.ok(Object.hasOwn(modules, id), id);
    return modules[id];
  }, module, module.exports));
  const M = module.exports;
  assert.deepEqual(M.order, ['exact extensionless match', 'explicit js extension']);
  assert.equal(M.readCycle(), 6);
  assert.equal(M.commonJsReceiver(), 'CommonJS receiver');
  assert.equal(M.esmReceiver, undefined);
  const lazy = M.load();
  assert.deepEqual(M.order, ['exact extensionless match', 'explicit js extension']);
  assert.equal((await lazy).default, 7);
  assert.equal((await M.loadStore()).createStore, store.createStore);
  assert.deepEqual(M.order, ['exact extensionless match', 'explicit js extension', 'lazy module']);
  assert.deepEqual(entries.map(({ name, type, file, label, group, min, max, step, options }) =>
    ({ name, type, file, label, group, min, max, step, options })), [
    { name: 'inset', type: 'number', file: 'index.tsx', label: 'Inset', group: ['Layout'], min: -5, max: 32, step: .5, options: undefined },
    { name: 'shade', type: 'select', file: 'index.tsx', label: 'Shade', group: [], min: undefined, max: undefined, step: undefined, options: ['red', 'blue'] },
  ]);
  assert.deepEqual(M.reads(), { inset: -2, shade: 'red', shadowed: 'local' });
  const siblings = document();
  const disposeSiblings = renderProject(M.SiblingProps, siblings);
  const doc = document();
  const dispose = renderProject(M.default, doc);
  try {
    const scene = find(doc.stage, 'index.tsx:3');
    assert.equal(scene.tag, 'Scene');
    const rect = find(doc.stage, 'index.tsx:rect');
    assert.ok(!('id' in rect.props));
    assert.equal(rect.props.x, 1);
    assert.equal(rect.props.fill, 'red');
    assert.equal(M.refTag(), 'div');
    assert.equal(find(doc.stage, 'after').parent.props.directive, 'local getter binding');
    assert.equal(find(doc.stage, 'svg-rect').tag, 'rect');
    assert.ok(!('__source' in find(doc.stage, 'svg-rect').props));
    assert.equal(find(doc.stage, 'index.tsx:label').props.__loop, 'index.tsx:9');
    assert.equal(find(doc.stage, 'index.tsx:index').props.__loop, 'index.tsx:11');
    assert.notEqual(find(doc.stage, 'index.tsx:outer-loop').props.__loop,
      find(doc.stage, 'index.tsx:inner-loop').props.__loop);
    assert.equal(find(doc.stage, 'namespaced').tag, 'svg:g');
    assert.equal(find(doc.stage, 'namespaced').props.directive, 'local getter binding');
    const reactive = find(doc.stage, 'reactive-props');
    const input = reactive.input;
    input.value = 'typed';
    const sibling = find(siblings.stage, 'sibling-html');
    const siblingInput = sibling.input;
    siblingInput.value = 'typed';
    const visible = find(doc.stage, 'inside');
    M.setShow(2);
    assert.equal(find(doc.stage, 'inside'), visible);
    assert.equal(reactive.input, input);
    assert.equal(reactive.input.value, 'typed');
    assert.equal(sibling.input, siblingInput);
    assert.equal(sibling.input.value, 'typed');
    const initial = snapshot(doc.stage);
    M.setState('x', 8);
    entries[0].set(4);
    entries[1].commit('blue');
    assert.equal(reactive.props.title, 'blue');
    assert.equal(reactive.input, input);
    assert.equal(find(siblings.stage, 'sibling-title').props.title, 'blue');
    assert.equal(sibling.input, siblingInput);
    M.setShow(0);
    assert.equal(reactive.input, undefined);
    assert.equal(sibling.input, undefined);
    assert.equal(rect.props.x, 12);
    assert.equal(rect.props.fill, 'blue');
    assert.equal(find(doc.stage, 'nested/tile.jsx:tile').props.fill, 'blue');
    assert.equal(find(doc.stage, 'index.tsx:fallback').tag, 'Ellipse');
    assert.equal(find(doc.stage, 'index.tsx:shown'), undefined);
    assert.equal(find(doc.stage, 'inside'), undefined);
    assert.equal(find(doc.stage, 'after').children[0].text, '8');
    const updated = snapshot(doc.stage);
    M.setShow(1);
    assert.equal(find(doc.stage, 'index.tsx:shown').tag, 'Group');
    assert.equal(find(doc.stage, 'inside').tag, 'span');
    return { initial, updated, restored: snapshot(doc.stage) };
  } finally {
    dispose();
    disposeSiblings();
  }
}
