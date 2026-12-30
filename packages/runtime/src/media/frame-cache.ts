/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

type FrameCacheConfig = {
  pixels: number;
  count: number;
}

type FrameTile = {
  tileIndex: number;
  frameIndex: number;
  revision: number;
}

type Frame = VideoFrame | ImageBitmap;

function getDisplaySize(frame: Frame) {
  if (frame instanceof VideoFrame) {
    return [frame.displayWidth, frame.displayHeight];
  }
  return [frame.width, frame.height]
}

/** The atlas layout for `count` tiles; `cells` is what it allocates. */
export function gridOf(count: number) {
  const columns = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  return { columns, rows, cells: columns * rows };
}

export class FrameCache {
  public readonly config: FrameCacheConfig;
  public readonly atlas = new OffscreenCanvas(0, 0);
  public readonly atlasCtx = this.atlas.getContext('2d')!;

  private tileWidth: number = 0;
  private tileHeight: number = 0;
  private columns: number = 0;
  private tiles: FrameTile[];
  private nextRevision = 0;

  public rotation: number = 0;
  public leftFrameIndex: number;
  public rightFrameIndex: number;
  public lastInserted: number = -1;

  public constructor(config: FrameCacheConfig) {
    this.config = config;
    this.leftFrameIndex = 0;
    this.rightFrameIndex = config.count - 1;
    this.tiles = [];
  }

  /** Pixel count of the backing atlas, used by the shared media budget. */
  public get allocatedPixels() {
    return this.atlas.width * this.atlas.height;
  }

  private resizeCaches(frame: Frame) {
    const rotation = this.rotation;
    const [width, height] = getDisplaySize(frame);
    const pixelCount = width * height;

    const factor = Math.min(1, Math.sqrt(this.config.pixels / pixelCount));

    const sourceWidth = rotation === 90 || rotation === 270
      ? height
      : width;

    const sourceHeight = rotation === 90 || rotation === 270
      ? width
      : height;

    this.tileWidth = Math.floor(sourceWidth * factor);
    this.tileHeight = Math.floor(sourceHeight * factor);

    // Lay tiles in a 2D grid
    const { columns, rows } = gridOf(this.config.count);
    this.columns = columns;

    const absoluteWidth = this.tileWidth * this.columns;
    const absoluteHeight = this.tileHeight * rows;

    if (this.atlas.width !== absoluteWidth || this.atlas.height !== absoluteHeight) {
      this.atlas.width = absoluteWidth;
      this.atlas.height = absoluteHeight;
      this.atlasCtx.imageSmoothingQuality = 'high';
      this.tiles = []; // setting the canvas size resets the tiles
    }
  }

  private evictTiles(nextFrameIndex: number) {
    if (this.tiles.length >= this.config.count) {
      this.tiles = this.tiles.filter(t => t.frameIndex >= this.leftFrameIndex && t.frameIndex <= this.rightFrameIndex);
    }

    // A full cache can still be entirely inside the active window. Keep the
    // nearest frames and free one tile before inserting, otherwise insertTile
    // would allocate a tile index outside the atlas backing store.
    if (this.tiles.length >= this.config.count) {
      let farthest = 0;
      let distance = -1;
      for (let i = 0; i < this.tiles.length; i++) {
        const candidateDistance = Math.abs(this.tiles[i].frameIndex - nextFrameIndex);
        if (candidateDistance > distance) {
          distance = candidateDistance;
          farthest = i;
        }
      }
      this.tiles.splice(farthest, 1);
    }
  }

  private insertTile(frame: Frame, frameIndex: number) {
    let tileIndex = 0;
    while (this.tiles.some(t => t.tileIndex === tileIndex)) {
      tileIndex++;
    }

    const ctx = this.atlasCtx;
    const x = (tileIndex % this.columns) * this.tileWidth;
    const y = Math.floor(tileIndex / this.columns) * this.tileHeight;

    ctx.clearRect(x, y, this.tileWidth, this.tileHeight);
    // Rotate directly into the tile so a 4K source never needs a second 4K canvas.
    if (this.rotation === 0) {
      ctx.drawImage(frame, x, y, this.tileWidth, this.tileHeight);
    } else {
      const swap = this.rotation === 90 || this.rotation === 270;
      const width = swap ? this.tileHeight : this.tileWidth;
      const height = swap ? this.tileWidth : this.tileHeight;
      ctx.save();
      try {
        ctx.translate(x + this.tileWidth / 2, y + this.tileHeight / 2);
        ctx.rotate((this.rotation * Math.PI) / 180);
        ctx.drawImage(frame, -width / 2, -height / 2, width, height);
      } finally {
        ctx.restore();
      }
    }
    this.tiles.push({ tileIndex, frameIndex, revision: ++this.nextRevision });
  }

  public has(frameIndex: number) {
    return this.tiles.some(t => t.frameIndex === frameIndex);
  }

  /**
   * Frame index of the cached frame closest to `frameIndex`, or `undefined` when
   * nothing is cached within `tolerance`. Ties resolve to the earlier frame, so a
   * playhead sitting between two cached frames never shows one that hasn't played yet.
   */
  public findNearest(frameIndex: number, tolerance: number): number | undefined {
    let best: number | undefined;
    let bestDistance = tolerance + 1;

    for (const tile of this.tiles) {
      const distance = Math.abs(tile.frameIndex - frameIndex);
      if (distance < bestDistance || (best !== undefined && distance === bestDistance && tile.frameIndex < best)) {
        bestDistance = distance;
        best = tile.frameIndex;
      }
    }

    return best;
  }

  public insert(frame: VideoFrame | ImageBitmap, index: number) {
    if (this.has(index)) return;

    this.evictTiles(index);
    this.resizeCaches(frame);
    this.insertTile(frame, index);
    this.lastInserted = index;
  }

  public findTile(frameIndex: number) {
    const tile = this.tiles.find(t => t.frameIndex === frameIndex);

    if (!tile) return;

    const x = (tile.tileIndex % this.columns) * this.tileWidth;
    const y = Math.floor(tile.tileIndex / this.columns) * this.tileHeight;

    return { x, y, width: this.tileWidth, height: this.tileHeight, revision: tile.revision };
  }

  public dispose() {
    this.atlas.width = 0;
    this.atlas.height = 0;
    this.tileWidth = 0;
    this.tileHeight = 0;
    this.columns = 0;
    this.lastInserted = -1;
    this.tiles = [];
  }
}
