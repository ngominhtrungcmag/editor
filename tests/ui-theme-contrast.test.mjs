/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../apps/web/src/index.css', import.meta.url), 'utf8');

function declarations(selector) {
  const marker = selector + ' {';
  const start = css.indexOf(marker);
  assert.ok(start >= 0, 'Missing ' + selector);
  const body = css.slice(start + marker.length, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)]
    .map(([, name, value]) => [name, value.trim()]));
}

const light = declarations(':root');
const dark = { ...light, ...declarations('[data-kb-theme="dark"]') };

function color(tokens, token, seen = new Set()) {
  assert.ok(!seen.has(token), 'Circular token ' + token);
  seen.add(token);
  const value = tokens[token];
  assert.ok(value, 'Missing color token ' + token);
  const alias = value.match(/^var\(--([\w-]+)\)$/);
  if (alias) return color(tokens, alias[1], seen);
  const hsl = value.match(/^hsla?\(([\d.]+),\s*([\d.]+)%,\s*([\d.]+)%,\s*([\d.]+)\)$/);
  assert.ok(hsl, 'Update test to resolve color syntax: ' + value);
  const [h, s, l, a] = hsl.slice(1).map(Number);
  const saturation = s / 100;
  const lightness = l / 100;
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  const channel = n => {
    const k = (n + h / 30) % 12;
    return lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4), a];
}

function composite([r, g, b, a], surface) {
  return [r, g, b].map((v, i) => v * a + surface[i] * (1 - a));
}

function luminance(rgb) {
  return rgb.reduce((sum, c, i) => sum + [0.2126, 0.7152, 0.0722][i] *
    (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4), 0);
}

function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const pairs = [
  ...['primary', 'primary-hover', 'primary-pressing'].map(bg => [bg, 'primary-foreground']),
  ...['tertiary', 'tertiary-hover', 'tertiary-pressing'].map(bg => [bg, 'tertiary-foreground']),
  ...['secondary', 'secondary-hover', 'secondary-pressing'].map(bg => [bg, 'secondary-foreground']),
  ...['destructive-solid', 'destructive-hover', 'destructive-pressing'].map(bg => [bg, 'destructive-foreground']),
  ['selection', 'selection-foreground'],
  ['destructive-accent', 'destructive-accent-foreground'],
  ['success-accent', 'success-accent-foreground'],
];

const utilities = declarations('@theme inline');
test('semantic color roles are exported to Tailwind utilities', () => {
  for (const name of new Set([...pairs.flat(), 'primary-ink', 'destructive'])) {
    assert.equal(utilities['color-' + name], 'var(--' + name + ')');
  }
});

for (const [theme, tokens] of Object.entries({ light, dark })) {
  for (const base of ['background', 'card', 'popover']) {
    const surface = color(tokens, base);
    for (const [background, foreground] of pairs) {
      test(theme + ' ' + base + ': ' + foreground + ' / ' + background, () => {
        const bg = composite(color(tokens, background), surface);
        const fg = composite(color(tokens, foreground), bg);
        const ratio = contrast(fg, bg);
        assert.ok(ratio >= 4.5, ratio.toFixed(2) + ':1 < 4.5:1');
      });
    }
    for (const name of ['primary-ink', 'destructive']) {
      test(theme + ' ' + base + ': ' + name + ' standalone text', () => {
        const ratio = contrast(composite(color(tokens, name), surface), surface.slice(0, 3));
        assert.ok(ratio >= 4.5, ratio.toFixed(2) + ':1 < 4.5:1');
      });
    }
  }
}
