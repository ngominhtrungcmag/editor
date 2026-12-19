/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { createPointer } from "./pointer";

type Region = [string, number, number, number, number, boolean?];

function setup() {
  const window = { devicePixelRatio: 2 };
  vi.stubGlobal('window', window);
  vi.stubGlobal('DOMPoint', class {
    x: number;
    y: number;
    constructor(x: number, y: number) {
      this.x = x;
      this.y = y;
    }
  });
  const canvas = {
    getBoundingClientRect: () => ({ left: 100, top: 50 }),
  } as HTMLCanvasElement;
  const ctx = {
    getTransform: () => ({
      transformPoint: ({ x, y }: DOMPoint) => ({ x: 2 * x + 4, y: 2 * y + 6 }),
    }),
  } as unknown as CanvasRenderingContext2D;
  const options: Parameters<typeof createPointer>[0] = { canvas, ctx };
  const pointer = createPointer(options);
  const event = (x: number, y: number, shiftKey = false) =>
    ({ clientX: x + 100, clientY: y + 50, button: 0, shiftKey }) as PointerEvent;
  const draw = (regions: Region[]) => regions.map(([id, x, y, w, h, pass]) =>
    pointer.scope('row').region(x, y, w, h, id, pass));
  return { window, options, pointer, event, draw };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('timeline pointer previous-frame contract', () => {
  it.each([
    [1.25, 0, 0, 0.75, 0.125, -0.25, 3.1, -2.3],
    [-1.25, 0, 0, -0.75, 0.125, -0.25, -3.1, 2.3],
    [0, 0, 0, 2, -1, 1, 0, 4],
    [0, 1, -1, 0, 4, 5, 2, 3],
    [1, 0.25, -0.5, 1, 4, 5, 2, 3],
    [1, 0, 0, 1, 0, 0, Infinity, 1],
  ])('matches four-corner hit and marquee bounds for matrix %j', (a, b, c, d, e, f, w, h) => {
    const { pointer, draw, event, window, options } = setup();
    window.devicePixelRatio = 1;
    const matrix = {
      is2D: true, a, b, c, d, e, f,
      transformPoint: ({ x, y }: DOMPoint) => ({ x: a * x + c * y + e, y: b * x + d * y + f }),
    };
    vi.spyOn(options.ctx!, 'getTransform').mockReturnValue(matrix as DOMMatrix);
    const x = -0.2;
    const y = 1.3;
    const corners = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]
      .map(([x, y]) => matrix.transformPoint(new DOMPoint(x, y)));
    const minX = Math.min(...corners.map(({ x }) => x));
    const maxX = Math.max(...corners.map(({ x }) => x));
    const minY = Math.min(...corners.map(({ y }) => y));
    const maxY = Math.max(...corners.map(({ y }) => y));
    const regions: Region[] = [['target', x, y, w, h]];
    pointer.move(event(0, 0));
    draw(regions);
    pointer.reset();

    for (const px of [minX - 1e-12, minX, (minX + maxX) / 2, maxX, maxX + 1e-12]) {
      for (const py of [minY - 1e-12, minY, (minY + maxY) / 2, maxY, maxY + 1e-12]) {
        const hit = px >= minX && px < maxX && py >= minY && py < maxY;
        expect(pointer.regionAt(px, py)).toBe(hit ? 'row/target' : null);
        options.marquee = { x: px, y: py, width: 0, height: 0 } as NonNullable<typeof options.marquee>;
        expect(draw(regions)[0].intersectsMarquee).toBe(
          !(maxX < px || minX > px || maxY < py || minY > py),
        );
      }
    }
  });

  it('matches the ordered scan across duplicate IDs, overlaps, passthrough and boundaries', () => {
    const { pointer, draw, event } = setup();
    const previous: Region[] = [
      ['back', 0, 0, 10, 10], ['pass', 1, 1, 8, 8, true],
      ['front', 2, 2, 5, 5], ['front', 20, 20, 5, 5],
      ['back', 3, 3, 3, 3, true], ['tie', 2, 2, 5, 5],
      ['pass', 2, 2, 2, 2, true],
    ];
    const current: Region[] = previous.map(([id]) => [id, 50, 50, 1, 1]);
    pointer.move(event(0, 0));
    draw(previous);
    pointer.reset();

    for (const x of [1, 2, 3, 4, 5, 6, 8.999, 9, 12, 22, 27]) {
      for (const y of [2, 3, 4, 5, 6, 7, 9.999, 10, 13, 23, 28]) {
        pointer.move(event(x, y));
        const matches = previous.filter(([, left, top, w, h]) =>
          x >= left + 2 && x < left + 2 + w && y >= top + 3 && y < top + 3 + h);
        const primary = matches.findLast(([, , , , , pass]) => !pass)?.[0];
        expect(pointer.regionAt(x, y)).toBe(primary ? `row/${primary}` : null);
        expect(draw(current).map(({ hovering }) => hovering)).toEqual(
          current.map(([id]) => id === primary || matches.some(([other, , , , , pass]) => id === other && pass)),
        );
      }
    }
  });

  it('re-evaluates coordinates, device pixel ratio and frame changes independently of marquee', () => {
    const { pointer, draw, event, window, options } = setup();
    const region: Region = ['target', 0, 0, 5, 5];
    pointer.move(event(6, 6));
    expect(draw([region])[0].hovering).toBe(false);
    pointer.reset();
    expect(draw([region])[0].hovering).toBe(true);
    expect(pointer.regionAt(30, 30)).toBeNull();

    window.devicePixelRatio = 1;
    options.marquee = { x: 14, y: 16, width: 1, height: 1 } as NonNullable<typeof options.marquee>;
    expect(draw([region])[0]).toMatchObject({ hovering: true, intersectsMarquee: true });
    pointer.move(event(14, 16, true));
    expect(draw([region])[0].hovering).toBe(false);
    expect(pointer.shiftPressed).toBe(true);
    pointer.move(event(6, 6));
    window.devicePixelRatio = 3;
    expect(draw([region])[0].hovering).toBe(false);
    window.devicePixelRatio = 2;
    expect(draw([region])[0].hovering).toBe(true);

    pointer.reset();
    pointer.reset();
    expect(draw([region])[0].hovering).toBe(false);
    expect(pointer.regionAt(6, 6)).toBeNull();
  });

  it('captures the primary through drag and applies click and double-click thresholds', () => {
    const { pointer, draw, event } = setup();
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const regions: Region[] = [['primary', 0, 0, 5, 5], ['pass', 0, 0, 5, 5, true]];
    pointer.move(event(3, 4));
    draw(regions);
    pointer.reset();

    pointer.down(event(3, 4));
    expect(draw(regions).map(({ pressed }) => pressed)).toEqual([true, true]);
    pointer.reset();
    pointer.move(event(8, 4));
    expect(draw(regions).map(({ hovering, dragging }) => [hovering, dragging])).toEqual([
      [false, true], [false, false],
    ]);
    pointer.up(event(8, 4));
    expect(draw(regions).every(({ clicked }) => !clicked)).toBe(true);
    pointer.reset();

    now += 500;
    pointer.down(event(3, 4));
    pointer.up(event(3, 4));
    expect(draw(regions).every(({ clicked, doubleClicked }) => clicked && !doubleClicked)).toBe(true);
    pointer.reset();
    now += 499;
    pointer.down(event(3, 4));
    pointer.up(event(3, 4));
    expect(draw(regions).every(({ doubleClicked }) => doubleClicked)).toBe(true);
  });
});
