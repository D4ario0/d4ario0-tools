/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen). Contains code derived from ZXing (Apache-2.0).
 */
/**
 * QR scanner: samples modules, corrects errors and decodes. Entry point is `decodeQR`.
 * @module
 */
import { type DecodeOpts, type Image, type InputFormat, type Luma, type Point, type QRScannerOpts, type Size, type _QRLayer, checkImage, checkOpts, copyLuma, isLE } from "./image.ts";
import { type Attempt, type DecodeResult, FAIL, Payload } from "./payload.ts";
import { type Ctx, FinderOverflow, type Plane, type ScannerLayer, type ScannerTriple, type Triple, bit, copyPattern, edgePitch, evalLow, finderPitch, fitPattern, makePattern, mapPoint, refineTriple, run, scanRows, siftDown, swapSet } from "./detect.ts";
import { adjugate, checkVersion, dist2, distance, packQuad, ptMul, snapSize, squareToQuad } from "./geometry.ts";
import { BYTES, ECC_BLOCKS, ECC_LEVELS, WORDS_PER_BLOCK, formatBits, maskBits, popcnt } from "./tables.ts";
import { EXP, LOG, inv, mul, rsCached } from "./reed-solomon.ts";
import { Panic } from "@d4ario0/stdx/Data/TaggedErrors";
import { Result } from "@d4ario0/stdx/Result";
import { InvalidImage, NotFound } from "./errors.ts";

class QRScanner {
  readonly layers: _QRLayer[];
  readonly opts: Readonly<QRScannerOpts>;
  width: number;
  height: number;
  luma: Uint8Array;
  // Version-sized scratch, grown by reserve() to the largest symbol attempted.
  private grid = new Uint8Array(0);
  private tmp8 = new Uint8Array(0);
  private codewords = new Uint8Array(0);
  private readonly tmp32 = new Uint32Array(4 * 16 * 3 + 16);
  private readonly tmp64 = new Float64Array(7 * 7 * 2 + (7 * 7 - 3) * 4);
  private readonly remainder = new Int32Array(8);
  private readonly payload = Payload.create();
  private readonly image: Luma;
  private staged = false;
  private resized = false;
  // Finder selection and projection reuse the same typed temporaries by phase. Three homographies
  // stay separate because decode fallbacks retain them across a failed payload attempt.
  private readonly triple: ScannerTriple = {
    tl: makePattern(),
    tr: makePattern(),
    bl: makePattern(),
    inverted: false,
    tlIndex: 0,
    trIndex: 0,
    blIndex: 0,
  };
  private blocked = 0;
  private readonly effort: number;
  private readonly timeLimit: number;
  private retryStart = 0;
  private retries = 0;
  // Homography phases do not overlap: `map` holds the active result while `from` and `to` are
  // scratch; `to` doubles as the fine-plane map until the next homography build.
  private readonly map = new Float64Array(9);
  private readonly from = new Float64Array(9);
  private readonly to = new Float64Array(9);
  private readonly alignPoint: Point = { x: 0.1, y: 0.1 };
  private readonly finePlane: Plane = {
    d: new Uint8Array(0),
    cut: new Int16Array(0),
    W: 0,
    H: 0,
    bw: 0,
    sh: 0,
  };
  private invertedProjection = false;
  private decodedSize = 0;

  constructor(init: QRScannerOpts) {
    const maxPixels = init.maxSize.width * init.maxSize.height;
    const maxSize = Object.freeze({ ...init.maxSize });
    const bytes = maxPixels;
    this.effort = init.effort === undefined ? 1 : init.effort;
    this.timeLimit = init.timeLimit === undefined ? 1000 / 60 : init.timeLimit;
    this.opts = Object.freeze({
      ...init,
      effort: this.effort,
      maxSize,
      timeLimit: this.timeLimit,
    });
    this.width = 0;
    this.height = 0;
    this.luma = new Uint8Array(bytes);
    this.image = { data: this.luma, height: 0, width: 0 };
    const layers: ScannerLayer[] = [];
    let width = maxSize.width;
    let height = maxSize.height;
    for (let i = 0; i < 4; i++) {
      if (i && Math.min(width, height) < 64) break;
      const blockWidth = Math.ceil(width / 8);
      const blockHeight = Math.ceil(height / 8);
      // Finder records start small and grow on demand, up to one per 7x7 cell.
      const centers = Math.min(64, Math.ceil(width / 7) * Math.ceil(height / 7));
      const luma = i ? new Uint8Array(width * height) : this.luma;
      const blocks = new Uint8Array(blockWidth * blockHeight);
      const cuts = new Int16Array(blockWidth * blockHeight);
      // Native-resolution descriptor for fine re-sampling from this layer (undefined on layer 0).
      const fine = i ? { luma: this.image, r: i } : undefined;
      layers.push({
        bitmap: new Int32Array(Math.ceil(width / 32) * height),
        blockHeight: 0,
        blockWidth: 0,
        blocks,
        cuts,
        height: 0,
        luma,
        lumaWords: isLE
          ? new Int32Array(luma.buffer, luma.byteOffset, luma.length >> 2)
          : undefined,
        patternCount: 0,
        patterns: new Float64Array(centers * 4),
        used: false,
        width: 0,
        words: 0,
        plane: {
          d: luma,
          cut: cuts,
          W: width,
          H: height,
          bw: Math.ceil(width / 8),
          sh: Math.log2(8),
        },
        context: {
          opts: this.opts,
          scale: 1 << i,
          ox: 0,
          oy: 0,
          fine,
        },
        search: false,
        found: false,
        inverted: new Uint8Array(centers),
        setCount: 0,
        setCursor: 0,
        sets: new Float64Array(256 * 5),
        setsReady: false,
        pickSum: -1,
        pickLo: 0,
        pickHi: 0,
      });
      width >>= 1;
      height >>= 1;
    }
    this.layers = layers;
  }

  // Decode corrected bytes through the QR payload/ECI parser.
  protected decodePayload(data: Uint8Array, dataLen: number, version: number): DecodeResult {
    return Payload.decode(this.payload, data, dataLen, version);
  }

  // Compose the square-to-output and input-to-square homographies from `from` and `to`.
  private mapQuad(out: Float64Array): void {
    squareToQuad(out, this.to);
    squareToQuad(this.to, this.from);
    adjugate(this.from, this.to);
    ptMul(out, out, this.from);
  }

  // Build the module-to-plane map from the finder-center square (BR is the alignment inset).
  private mapFinderQuad(
    out: Float64Array,
    size: number,
    t: Triple,
    brX: number,
    brY: number
  ): void {
    const c = 3.5;
    packQuad(this.from, c, c, size - c, c, size - 6.5, size - 6.5, c, size - c);
    packQuad(this.to, t.tl.x, t.tl.y, t.tr.x, t.tr.y, brX, brY, t.bl.x, t.bl.y);
    this.mapQuad(out);
  }

  // Grow the module grid, function map and codeword scratch to one symbol size: a scanner
  // that only ever meets small symbols never pays for Version 40.
  private reserve(size: number): void {
    if (this.grid.length >= size * size) return;
    this.grid = new Uint8Array(size * size);
    this.tmp8 = new Uint8Array(size * size);
    this.codewords = new Uint8Array(BYTES[(size - 17) / 4 - 1]!);
  }

  // Fill the reusable alignment-position prefix for one QR version and return its length.
  private setAlignments(ver: number): number {
    if (ver === 1) return 0;
    const last = 17 + 4 * ver - 7;
    const count = Math.ceil((last - 6) / 28);
    let interval = Math.floor((last - 6) / count);
    if (interval & 1) interval++;
    else if (((last - 6) % count) * 2 >= count) interval += 2;
    const positions = this.tmp8;
    positions[0] = 6;
    for (let i = 1; i < count; i++) positions[i] = last - (count - i) * interval;
    positions[count] = last;
    return count + 1;
  }

  /** Convert one source image into the preallocated native luma layer. */
  addImage(img: Image, format: InputFormat): void {
    copyLuma(this.luma, img, format);
    this.stage(img);
  }

  // Reset every per-image field after copied or direct-written pixels become active.
  private stage({ width, height }: Size): void {
    this.width = width;
    this.image.width = width;
    this.height = height;
    this.image.height = height;
    // Indexed loop: staging runs per frame and its for-of array iterator was the one
    // allocation escape analysis kept (V8.TFEscapeAnalysis showed 3 surviving Allocate nodes).
    let aw = width;
    let ah = height;
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i] as ScannerLayer;
      const used = !i || Math.min(aw, ah) >= 64;
      layer.used = used;
      // A frame too small for a half layer (shorter side under 128) always searches native.
      layer.search = used;
      layer.width = used ? aw : 0;
      layer.height = used ? ah : 0;
      layer.words = used ? Math.ceil(aw / 32) : 0;
      layer.blockWidth = used ? Math.ceil(aw / 8) : 0;
      layer.blockHeight = used ? Math.ceil(ah / 8) : 0;
      layer.patternCount = 0;
      layer.plane.W = layer.width;
      layer.plane.H = layer.height;
      layer.plane.bw = layer.blockWidth;
      layer.context.ox = 0;
      layer.context.oy = 0;
      layer.found = false;
      layer.setCount = 0;
      layer.setCursor = 0;
      layer.setsReady = false;
      layer.pickSum = -1;
      aw >>= 1;
      ah >>= 1;
    }
    this.staged = true;
    this.resized = false;
    this.blocked = 0;
    this.retryStart = 0;
    this.retries = 0;
  }

  clean(): void {
    this.payload.position = 0;
    this.payload.bytes.fill(0);
    this.height = 0;
    this.image.height = 0;
    this.staged = false;
    this.resized = false;
    this.blocked = 0;
  }

  // Project a module center, then classify its source pixel against the owning threshold block.
  private read(s: Plane, map: Float64Array, mx: number, my: number): number {
    const point = mapPoint(map, mx, my);
    // Module coordinates describe cell centers; floor maps projected boundary
    // values to the containing source pixel instead of crossing into its neighbor.
    const px = Math.floor(point.x);
    const py = Math.floor(point.y);
    if (px < 0 || py < 0 || px >= s.W || py >= s.H) return 0;
    const dark = s.d[py * s.W + px]! <= s.cut[(py >> s.sh) * s.bw + (px >> s.sh)]!;
    return dark !== this.invertedProjection ? 1 : 0;
  }

  // Recover the fourth corner of a projective finder square from its three local pitches.
  private perspective(t: Triple, p0: number, p1: number, p2: number) {
    const { tl, tr, bl } = t;
    // Under a homography local pitch changes with the inverse 3/2 power of
    // its denominator, so the 2/3 pitch ratio recovers each corner weight.
    const wx = Math.cbrt(p0 / p1) ** 2;
    const wy = Math.cbrt(p0 / p2) ** 2;
    const cornerDen = wx + wy - 1;
    if (!cornerDen) return false;
    const brX = (wx * tr.x + wy * bl.x - tl.x) / cornerDen;
    const brY = (wx * tr.y + wy * bl.y - tl.y) / cornerDen;
    const dx3 = tl.x - tr.x + brX - bl.x;
    const dy3 = tl.y - tr.y + brY - bl.y;
    // The projective body is squareToQuad on (tl,tr,br,bl); keep the den!=0 guard the shared
    // helper omits (it would divide by zero where this caller must report failure instead).
    if ((dx3 || dy3) && !((tr.x - brX) * (bl.y - brY) - (bl.x - brX) * (tr.y - brY))) return false;
    packQuad(this.to, tl.x, tl.y, tr.x, tr.y, brX, brY, bl.x, bl.y);
    squareToQuad(this.map, this.to);
    return true;
  }

  // Best 5x5-template placement on a 7x7 offset lattice around (bx,by): offsets are sx*mul
  // (grid: half-module steps, ties broken toward the smallest offset; perspective: unit
  // steps — the c6 doubled pixel offsets -6..6 step 2 pre-divided — first best wins).
  private searchAlign(
    s: Plane,
    map: Float64Array,
    scale: number,
    side: number,
    bx: number,
    by: number,
    mul: number,
    tie: boolean
  ): boolean {
    let bestX = 0;
    let bestY = 0;
    let bestErrors = tie ? Infinity : 5 + 1;
    for (let sy = -3; sy <= 3; sy++)
      for (let sx = -3; sx <= 3; sx++) {
        const dx = sx * mul;
        const dy = sy * mul;
        const cap = bestErrors + +tie;
        // Count capped 5x5 alignment-template mismatches at this mapped module offset.
        let errors = 0;
        for (let y = -2; y <= 2 && errors < cap; y++)
          for (let x = -2; x <= 2; x++) {
            const dark = !!this.read(
              s,
              map,
              scale + (bx + dx + x) / side,
              scale + (by + dy + y) / side
            );
            const edge = Math.abs(x) === 2 || Math.abs(y) === 2;
            if (dark !== (edge || (x === 0 && y === 0)) && ++errors >= cap) break;
          }
        if (errors > bestErrors || (!tie && errors === bestErrors)) continue;
        if (errors === bestErrors && dx * dx + dy * dy >= bestX * bestX + bestY * bestY) continue;
        bestX = dx;
        bestY = dy;
        bestErrors = errors;
      }
    if (bestErrors > 5) return false;
    const p = mapPoint(map, scale + (bx + bestX) / side, scale + (by + bestY) / side);
    this.alignPoint.x = p.x;
    this.alignPoint.y = p.y;
    return true;
  }

  // Test whether a finder lies inside an affine QR region already decoded on any pyramid layer.
  private excluded(layer: ScannerLayer, index: number): boolean {
    if (!this.blocked) return false;
    const scale = layer.context.scale;
    const offset = (scale - 1) / 2;
    const pos = 4 * index;
    const x = scale * layer.patterns[pos]! + offset;
    const y = scale * layer.patterns[pos + 1]! + offset;
    for (const source of this.layers as ScannerLayer[]) {
      if (!source.found) continue;
      const sourceScale = source.context.scale;
      const sourceOffset = (sourceScale - 1) / 2;
      const s = source.patterns;
      for (let i = 0; i < source.patternCount; i++) {
        const state = source.inverted[i]!;
        if (!(state & 2)) continue;
        if (!(state & 4)) continue;
        const tl = 4 * i;
        const tr = 4 * s[tl + 2]!;
        const bl = 4 * s[tl + 3]!;
        const ux = sourceScale * (s[tr]! - s[tl]!);
        const uy = sourceScale * (s[tr + 1]! - s[tl + 1]!);
        const vx = sourceScale * (s[bl]! - s[tl]!);
        const vy = sourceScale * (s[bl + 1]! - s[tl + 1]!);
        const determinant = ux * vy - uy * vx;
        const dx = x - (sourceScale * s[tl]! + sourceOffset);
        const dy = y - (sourceScale * s[tl + 1]! + sourceOffset);
        const across = (dx * vy - dy * vx) / determinant;
        const down = (dy * ux - dx * uy) / determinant;
        const padding = s[tr + 2]!;
        if (across >= -padding && across <= 1 + padding && down >= -padding && down <= 1 + padding)
          return true;
      }
    }
    return false;
  }

  // Mark this layer's finders that fall inside any already decoded QR region.
  private exclude(layer: ScannerLayer): void {
    for (let i = 0; i < layer.patternCount; i++) {
      if (layer.inverted[i]! & 2 || !this.excluded(layer, i)) continue;
      layer.inverted[i]! |= 2;
      this.blocked++;
    }
  }

  // Bounded candidate retention is identical for mandatory and retry selection; they differ only
  // in their rank expression and capacity. Equal ranks keep the earlier slot.
  private retain(index: number, rank: number, count: number, capacity: number, offset = 0): number {
    const ranks = this.tmp64;
    if (count < capacity) {
      this.tmp32[count] = index;
      ranks[offset + count] = rank;
      return count + 1;
    }
    let worst = 0;
    for (let i = 1; i < count; i++) if (ranks[offset + worst]! < ranks[offset + i]!) worst = i;
    if (rank >= ranks[offset + worst]!) return count;
    this.tmp32[worst] = index;
    ranks[offset + worst] = rank;
    return count;
  }

  // Assign three finder records to TL/TR/BL by longest side, then enforce clockwise orientation.
  private makeTriple(layer: ScannerLayer, i0: number, i1: number, i2: number) {
    const pts = layer.patterns;
    const p0 = i0 * 4;
    const p1 = i1 * 4;
    const p2 = i2 * 4;
    const d01 = dist2(pts, p0, p1);
    const d12 = dist2(pts, p1, p2);
    const d02 = dist2(pts, p0, p2);
    let tl = i2;
    let bl = i0;
    let tr = i1;
    if (d12 >= d01 && d12 >= d02) {
      tl = i0;
      bl = i1;
      tr = i2;
    } else if (d02 >= d12 && d02 >= d01) {
      tl = i1;
      bl = i0;
      tr = i2;
    }
    copyPattern(layer, tl, this.triple.tl);
    copyPattern(layer, bl, this.triple.bl);
    copyPattern(layer, tr, this.triple.tr);
    const { tl: topLeft, tr: topRight, bl: bottomLeft } = this.triple;
    if (
      (topRight.x - topLeft.x) * (bottomLeft.y - topLeft.y) -
        (topRight.y - topLeft.y) * (bottomLeft.x - topLeft.x) <
      0
    ) {
      // The copies are untouched since copyPattern, so swapping roles is a re-copy from the
      // swapped source records — no scratch pattern needed.
      const index = tr;
      tr = bl;
      bl = index;
      copyPattern(layer, tr, topRight);
      copyPattern(layer, bl, bottomLeft);
    }
    this.triple.tlIndex = tl;
    this.triple.trIndex = tr;
    this.triple.blIndex = bl;
    return this.triple;
  }

  // Best triple of one polarity for the mandatory attempt, into tmp64[polarity * 4..] as
  // (i0, i1, i2, relative error). Raw error rejects square cross-symbol mixes in dense grids;
  // sparse scenes use relative error minus row confidence to reject small data pseudo-squares.
  private pickPolarity(layer: ScannerLayer, polarity: number): boolean {
    const pts = layer.patterns;
    const candidates = this.tmp32;
    let confirmed = 0;
    for (let i = 0; i < layer.patternCount; i++) {
      const state = layer.inverted[i]!;
      if ((state & 1) !== polarity || state & 2) continue;
      if (pts[i * 4 + 3]! >= 2) confirmed++;
    }
    // Once three centers exist, require two row hits to reject one-row data patterns.
    const minimum = confirmed >= 3 ? 2 : 1;
    let count = 0;
    for (let i = 0; i < layer.patternCount; i++) {
      const state = layer.inverted[i]!;
      if ((state & 1) !== polarity || state & 2) continue;
      const confidence = pts[i * 4 + 3]!;
      if (confidence < minimum) continue;
      // Retain the strongest 16 centers per polarity to keep cubic geometry bounded.
      count = this.retain(i, -confidence, count, 16, 8);
    }
    if (count < 3) return false;
    // Cache the nearest scale-consistent upper-layer centers. Without this rescue, perspective
    // squeeze made the module-ratio gate lose 46 of 168 perspective decodes.
    const found = this.tmp32;
    found.fill(0, 16);
    const lowerIndex = this.layers.indexOf(layer);
    for (let upperIndex = lowerIndex + 1; upperIndex < this.layers.length; upperIndex++) {
      const upper = this.layers[upperIndex] as ScannerLayer;
      if (!upper.used || !upper.found) continue;
      const scale = upper.context.scale / layer.context.scale;
      const offset = (scale - 1) / 2;
      for (let slot = 0; slot < count; slot++) {
        const at = 4 * candidates[slot]!;
        const ms = pts[at + 2];
        let b0 = -1;
        let b1 = -1;
        let b2 = -1;
        let d0 = Infinity;
        let d1 = Infinity;
        let d2 = Infinity;
        for (let i = 0; i < upper.patternCount; i++) {
          if ((upper.inverted[i]! & 1) !== polarity) continue;
          if (upper.inverted[i]! & 2) continue;
          const pos = 4 * i;
          const mappedMs = scale * upper.patterns[pos + 2]!;
          const smallest = Math.min(ms!, mappedMs);
          const largest = Math.max(ms!, mappedMs);
          // Reject unrelated scales above 2:1; this and the distance gate added +27/-0 rasters.
          if (largest > 2 * smallest) continue;
          const dx = scale * upper.patterns[pos]! + offset - pts[at]!;
          const dy = scale * upper.patterns[pos + 1]! + offset - pts[at + 1]!;
          const distance = dx * dx + dy * dy;
          if (distance >= 4 * largest ** 2 || distance >= d2) continue;
          if (distance < d0) {
            b2 = b1;
            d2 = d1;
            b1 = b0;
            d1 = d0;
            b0 = i;
            d0 = distance;
          } else if (distance < d1) {
            b2 = b1;
            d2 = d1;
            b1 = i;
            d1 = distance;
          } else {
            b2 = i;
            d2 = distance;
          }
        }
        const base = 16 + (upperIndex * 16 + slot) * 3;
        found[base] = b0 + 1;
        found[base + 1] = b1 + 1;
        found[base + 2] = b2 + 1;
      }
    }
    // 1.4 is the zero-loss ambiguous-set choice; isolated 1.8 retained all 7,178 rasters.
    const moduleRatioMax = count === 3 ? 1.8 : 1.4;
    let best0 = -1;
    let best1 = -1;
    let best2 = -1;
    let bestScale = 0;
    let bestScore = Infinity;
    let bestConfidence = 0;
    let rankedScore = Infinity;
    let rankedConfidence = 0;
    let ranked0 = -1;
    let ranked1 = -1;
    let ranked2 = -1;
    let rankedRelative = Infinity;
    for (let i = 0; i < count - 2; i++) {
      const i0 = candidates[i]!;
      const p0 = i0 * 4;
      for (let j = i + 1; j < count - 1; j++) {
        const i1 = candidates[j]!;
        const p1 = i1 * 4;
        const d01 = dist2(pts, p0, p1);
        for (let k = j + 1; k < count; k++) {
          const i2 = candidates[k]!;
          const p2 = i2 * 4;
          const minMs = Math.min(pts[p0 + 2]!, pts[p1 + 2]!, pts[p2 + 2]!);
          const maxMs = Math.max(pts[p0 + 2]!, pts[p1 + 2]!, pts[p2 + 2]!);
          const nativeConfidence = Math.min(pts[p0 + 3]!, pts[p1 + 3]!, pts[p2 + 3]!);
          if (
            maxMs > moduleRatioMax * minMs &&
            // The measured sparse ambiguity has eight eligible centers.
            (count !== 8 || nativeConfidence < 4)
          ) {
            let matched = false;
            // Check whether an upper layer confirms all three slots with distinct centers.
            upper: for (
              let upperIndex = lowerIndex + 1;
              upperIndex < this.layers.length;
              upperIndex++
            ) {
              let first = 0;
              let second = 0;
              for (let role = 0; role < 3; role++) {
                const slot = role ? (role === 1 ? j : k) : i;
                const base = 16 + (upperIndex * 16 + slot) * 3;
                let selected = 0;
                for (let rank = 0; rank < 3; rank++) {
                  const candidate = found[base + rank];
                  if (!candidate || candidate === first || candidate === second) continue;
                  selected = candidate;
                  break;
                }
                if (!selected) continue upper;
                if (!role) first = selected;
                else if (role === 1) second = selected;
              }
              matched = true;
              break;
            }
            if (!matched) continue;
          }
          const d12 = dist2(pts, p1, p2);
          const d02 = dist2(pts, p0, p2);
          const a = Math.min(d01, d12, d02);
          const c = Math.max(d01, d12, d02);
          const b = d01 + d12 + d02 - a - c;
          const geometry = Math.abs(c - 2 * b) + Math.abs(c - 2 * a);
          const confidence = pts[p0 + 3]! + pts[p1 + 3]! + pts[p2 + 3]!;
          if (geometry < bestScore) {
            bestScore = geometry;
            bestScale = c;
            bestConfidence = confidence;
            best0 = i0!;
            best1 = i1!;
            best2 = i2!;
          }
          if (count > 8) continue;
          // A small row-hit weight breaks near-equal geometry scores toward stronger evidence.
          const score = geometry / c - 0.01 * confidence;
          if (score >= rankedScore) continue;
          rankedScore = score;
          rankedConfidence = confidence;
          rankedRelative = geometry / c;
          ranked0 = i0!;
          ranked1 = i1!;
          ranked2 = i2!;
        }
      }
    }
    if (best0 < 0) return false;
    let relative = bestScore / bestScale;
    // Small candidate sets describe one symbol; crowded scenes keep raw geometry
    // so finder centers from adjacent symbols cannot be mixed.
    if (
      (count <= 7 &&
        // 0.08..0.12 isolates the measured ambiguous-triplet band.
        relative >= 0.08 &&
        relative <= 0.12) ||
      (count > 7 &&
        count <= 8 &&
        rankedConfidence >= 2 * bestConfidence &&
        rankedConfidence <= 4 * bestConfidence)
    ) {
      best0 = ranked0;
      best1 = ranked1;
      best2 = ranked2;
      relative = rankedRelative;
    }
    const base = polarity * 4;
    const state = this.tmp64;
    state[base] = best0;
    state[base + 1] = best1;
    state[base + 2] = best2;
    state[base + 3] = relative;
    return true;
  }

  // Reject wrong triples/dimensions from their alternating timing tracks before full sampling.
  private timing(s: Plane, map: Float64Array, size: number): boolean {
    // Require 75% agreement across the horizontal and vertical tracks.
    let gh = 0;
    let gv = 0;
    let n = 0;
    const N = size - 2 * 8;
    const track = 6 + 0.5;
    for (let i = 8; i < size - 8; i++) {
      const c = i + 0.5;
      const e = 1 - (i & 1);
      if (this.read(s, map, c, track) === e) gh++;
      if (this.read(s, map, track, c) === e) gv++;
      n++;
      // A wrong triple or dimension reads timing noise and dies before the
      // size² projection and Reed-Solomon work.
      if (100 * (gh + gv + 2 * (N - n)) < 150 * N && gh !== n && gv !== n) return false;
    }
    return 100 * (gh + gv) >= 150 * N || gh === N || gv === N;
  }

  // Search a window around the expected bottom-right alignment pattern center for a dark run
  // of ~1 module flanked by light, cross-checked vertically. Alignment detection is finder
  // detection with a [1] pattern instead of 1:1:3:1:1, so it shares run(); keep the layer explicit
  // because this search reads the native bitmap even when projection later samples a fine plane.
  private findBasicAlign(layer: ScannerLayer, ex: number, ey: number, ms: number): boolean {
    const R = Math.max(Math.round(5 * ms), 8);
    let found = false;
    let bestD = Infinity;
    const yLo = Math.max(1, Math.round(ey - R));
    const yHi = Math.min(layer.height - 2, Math.round(ey + R));
    const xLo = Math.max(1, Math.round(ex - R));
    const xHi = Math.min(layer.width - 2, Math.round(ex + R));
    const dark = +!this.invertedProjection;
    // Integer cap: run() counts at most cap+1 bits, reproducing the historical while-loop's
    // ceil(3 * ms) maximum for integer and fractional pitches alike.
    const capV = Math.ceil(3 * ms) - 1;
    for (let y = yLo; y <= yHi; y++) {
      // A dark run continuing from before the window is not a start; skip past it first.
      let x = xLo;
      if (bit(layer, x - 1, y) === dark) x += run(layer, x, y, 1, 0, dark, Infinity);
      while (x <= xHi) {
        x += run(layer, x, y, 1, 0, 1 - dark, Infinity);
        if (x > xHi) break;
        // Cap xHi + 1 - x truncates like the historical end <= xHi + 1 scan bound.
        const w = run(layer, x, y, 1, 0, dark, xHi + 1 - x);
        const cx = x + w / 2;
        const cxi = Math.round(cx);
        x += w + 1; // rejected runs contain no starts; the pixel after a full run is light
        if (w < 0.4 * ms || w > 2.5 * ms) continue;
        const up = run(layer, cxi, y - 1, 0, -1, dark, capV);
        const down = run(layer, cxi, y + 1, 0, 1, dark, capV);
        const h = up + down + 1;
        if (h < 0.4 * ms || h > 2.5 * ms) continue;
        const cy = y - up + h / 2;
        const dist = (cx - ex) * (cx - ex) + (cy - ey) * (cy - ey);
        if (dist < bestD) {
          bestD = dist;
          found = true;
          this.alignPoint.x = cx;
          this.alignPoint.y = cy;
        }
      }
    }
    return found;
  }

  // Map detected geometry into caller coordinates and cache the one terminal callback payload.
  // Retarget a coarse-layer homography and threshold grid to its native-resolution luma.
  private upgrade(p: Plane, map: Float64Array, ctx: Ctx): number {
    const fine = ctx.fine;
    if (!fine) return 0;
    const sc = 1 << fine.r;
    const off = (sc - 1) / 2;
    // A layer pixel x sits at 2^r*x + (2^r-1)/2 in native coordinates.
    const scaled = this.to;
    for (let i = 0; i < 6; i++) scaled[i] = sc * map[i]! + off * map[6 + (i % 3)]!;
    scaled[6] = map[6]!;
    scaled[7] = map[7]!;
    scaled[8] = map[8]!;
    const plane = this.finePlane;
    const sh = p.sh + fine.r;
    plane.d = fine.luma.data;
    plane.cut = p.cut;
    plane.W = Math.min(fine.luma.width, p.bw << sh);
    plane.H = Math.min(fine.luma.height, ((p.cut.length / p.bw) | 0) << sh);
    plane.bw = p.bw;
    plane.sh = sh;
    return sc;
  }

  // Parse format/function bits, deinterleave and correct codewords, then decode the payload.
  // A mirror image locates like any symbol, since finders and timing are symmetric, and
  // fails only at the format and data bits, so a failed read is retried on the transposed
  // grid, which is the upright symbol. The symbology expects a reader to read mirror images;
  // a camera plane can arrive mirrored with no metadata saying so.
  private decodeGrid(size: number): Attempt {
    const result = this.decodeOriented(size);
    if (!(result instanceof Error)) return result;
    const grid = this.grid;
    for (let y = 1; y < size; y++)
      for (let x = 0; x < y; x++) {
        const a = y * size + x;
        const b = x * size + y;
        const t = grid[a];
        grid[a] = grid[b]!;
        grid[b] = t!;
      }
    const mirrored = this.decodeOriented(size);
    return mirrored instanceof Error ? result : mirrored;
  }

  private decodeOriented(size: number): Attempt {
    let decoded: Attempt = FAIL.format;
    if (!checkVersion(this.grid, size)) decoded = FAIL.version;
    else {
      const m = this.grid;
      let f1 = 0;
      let f2 = 0;
      for (let i = 0; i < 15; i++) {
        const b1 =
          i < 6
            ? m[i * size + 8]!
            : i < 8
              ? m[(i + 1) * size + 8]!
              : i === 8
                ? m[8 * size + 7]!
                : m[8 * size + 14 - i]!;
        const b2 = i < 8 ? m[8 * size + size - 1 - i]! : m[(size - 15 + i) * size + 8]!;
        f1 |= b1 << i;
        f2 |= b2 << i;
      }
      // Last in-radius (ecc,mask) wins per copy, matching the original overwrite scan.
      let aEcc = -1;
      let bEcc = -1;
      let aMask = 0;
      let bMask = 0;
      let aDistance = 0;
      let bDistance = 0;
      for (let ecc = 0; ecc < ECC_LEVELS.length; ecc++)
        for (let mask = 0; mask < 8; mask++) {
          const bits = formatBits(ECC_LEVELS[ecc]!, mask);
          const d1 = popcnt(bits ^ f1);
          const d2 = popcnt(bits ^ f2);
          if (d1 <= 3) {
            aEcc = ecc;
            aMask = mask;
            aDistance = d1;
          }
          if (d2 <= 3) {
            bEcc = ecc;
            bMask = mask;
            bDistance = d2;
          }
        }
      const same = aEcc === bEcc && aMask === bMask;
      // Store copy B first when it is the only candidate or strictly closer.
      const firstB = bEcc >= 0 && (aEcc < 0 || (!same && bDistance < aDistance));
      const aFormat = aEcc < 0 ? -1 : (aEcc << 3) | aMask;
      const bFormat = bEcc < 0 ? -1 : (bEcc << 3) | bMask;
      const first = firstB ? bFormat : aFormat;
      const second = firstB ? aFormat : bEcc >= 0 && !same ? bFormat : -1;
      for (let formatValue = first; formatValue >= 0;) {
        format: {
          const eccIndex = formatValue >> 3;
          const mask = formatValue & 7;
          const ver = (size - 17) / 4;
          const fun = this.tmp8;
          fun.fill(0, 0, size * size);
          for (let finder = 0; finder < 3; finder++) {
            const fx = finder === 1 ? size - 7 : 0;
            const fy = finder === 2 ? size - 7 : 0;
            for (let dy = -1; dy < 8; dy++)
              for (let dx = -1; dx < 8; dx++) {
                const x = fx + dx;
                const y = fy + dy;
                if (x >= 0 && y >= 0 && x < size && y < size) fun[y * size + x] = 1;
              }
          }
          const count = this.setAlignments(ver);
          const align = this.tmp8;
          for (let yi = 0; yi < count; yi++)
            for (let xi = 0; xi < count; xi++) {
              const ax = align[xi]!;
              const ay = align[yi]!;
              if (fun[ay * size + ax]) continue;
              for (let dy = -2; dy <= 2; dy++)
                for (let dx = -2; dx <= 2; dx++) fun[(ay + dy) * size + ax + dx] = 1;
            }
          for (let i = 0; i < size; i++) {
            fun[6 * size + i] = 1;
            fun[i * size + 6] = 1;
          }
          for (let i = 0; i <= 8; i++) {
            fun[i * size + 8] = 1;
            fun[8 * size + i] = 1;
            if (i < 8) {
              fun[8 * size + size - 1 - i] = 1;
              fun[(size - 1 - i) * size + 8] = 1;
            }
          }
          if (ver >= 7)
            for (let i = 0; i < 18; i++) {
              const x = size - 11 + (i % 3);
              const y = (i / 3) | 0;
              fun[y * size + x] = 1;
              fun[x * size + y] = 1;
            }
          const bytes = this.codewords;
          const total = BYTES[ver - 1]!;
          const limit = 8 * total;
          const grid = this.grid;
          let bit = 0;
          let acc = 0;
          let dir = -1;
          let y = size - 1;
          for (let xOffset = size - 1; xOffset > 0; xOffset -= 2) {
            if (xOffset === 6) xOffset = 6 - 1;
            // Mask predicates repeat every 12 rows: pack one period per column into a word.
            let mask0 = 0;
            let mask1 = 0;
            for (let i = 0; i < 12; i++) {
              mask0 |= ((maskBits(xOffset, i) >> mask) & 1) << i;
              mask1 |= ((maskBits(xOffset - 1, i) >> mask) & 1) << i;
            }
            let ym = y % 12;
            for (;;) {
              const row = y * size;
              for (let j = 0; j < 2; j++) {
                const x = xOffset - j;
                if (fun[row + x]) continue;
                // Codewords fill in walk order, so each byte lands whole after its eighth bit.
                if (bit < limit) {
                  acc = (acc << 1) | (grid[row + x]! ^ (((j ? mask1 : mask0) >> ym) & 1));
                  if ((bit & 7) === 7) {
                    bytes[bit >> 3] = acc;
                    acc = 0;
                  }
                }
                bit++;
              }
              if (y + dir < 0 || y + dir >= size) break;
              y += dir;
              ym += dir;
              if (ym < 0) ym = 11;
              else if (ym === 12) ym = 0;
            }
            dir = -dir;
          }
          const ecc = ECC_LEVELS[eccIndex];
          const words = WORDS_PER_BLOCK[ecc!][ver - 1]!;
          const blocks = ECC_BLOCKS[ecc!][ver - 1]!;
          const shortLen = Math.floor(total / blocks) - words;
          const shortBlocks = blocks - (total % blocks);
          // Extraction is tmp8's final function-map read. Derived block lengths/offsets stay
          // scalar; its prefix holds RS polynomials and its dead tail holds deinterleaved blocks.
          const syndromes = 0;
          const sigma = words!;
          const previous = 2 * words + 1;
          const next = 3 * words + 2;
          const blockBase = 4 * words + 3;
          const blockLen = shortLen + words;
          const blockBytes = fun;
          let pos = 0;
          // QR interleaving writes every data column before every ECC column; both share the same
          // block walk, with only the column count and destination base changing by phase.
          for (let ecc = 0; ecc < 2; ecc++)
            for (let i = 0; i < (ecc ? words : shortLen + 1)!; i++)
              for (let block = 0; block < blocks; block++) {
                const length = blockLen + +(block >= shortBlocks);
                if (!ecc && i >= length - words) continue;
                const offset = blockBase + block * blockLen + Math.max(0, block - shortBlocks);
                blockBytes[offset + (ecc ? length - words : 0) + i] = bytes[pos++]!;
              }
          const dataLen = total - words * blocks;
          // Deinterleaving has copied every codeword into blockBytes, so corrected payload bytes
          // can replace the now-dead interleaved stream in the same arena.
          const data = bytes;
          pos = 0;
          for (let block = 0; block < blocks; block++) {
            const offset = blockBase + block * blockLen + Math.max(0, block - shortBlocks);
            const length = blockLen + +(block >= shortBlocks);
            let corrected = false;
            correct: {
              // Byte offsets in tmp8: syndromes, sigma, previous, and next. All four are live
              // during Berlekamp-Massey; previous/next become omega/locations afterward.
              // The generator divides an intact block: a zero LFSR remainder, computed exactly
              // as the encoder does from its products table, settles the common case without
              // syndromes (a zero remainder and all-zero syndromes are the same condition).
              // Coefficient j lives in byte j & 3 of word j >> 2; the top word's spare bytes shift
              // in zeros and fold zero products, so they stay zero.
              const products = rsCached(words!).mul32;
              const rem = this.remainder;
              const stride = (words + 3) >> 2;
              const last = stride - 1;
              rem.fill(0, 0, stride);
              for (let i = 0; i < length; i++) {
                const base = (blockBytes[offset + i]! ^ (rem[0]! & 0xff)) * stride;
                for (let j = 0; j < last; j++)
                  rem[j] = ((rem[j]! >>> 8) | (rem[j + 1]! << 24)) ^ products[base + j]!;
                rem[last] = (rem[last]! >>> 8) ^ products[base + last]!;
              }
              let dirty = 0;
              for (let j = 0; j < stride; j++) dirty |= rem[j]!;
              if (!dirty) {
                corrected = true;
                break correct;
              }
              // The register holds x^words * C(x) mod g(x), which agrees with the block at every
              // generator root up to the factor alpha^(i * words), so the syndromes come from its
              // `words` coefficients instead of the whole block.
              for (let k = 0; k < words; k++) fun[next + k] = (rem[k >> 2]! >> ((k & 3) * 8)) & 0xff;
              for (let i = 0; i < words; i++) {
                let value = 0;
                for (let k = 0; k < words; k++) value = mul(value, EXP[i]!) ^ fun[next + k]!;
                fun[syndromes + i] = mul(value, EXP[255 - ((i * words) % 255)]!);
              }
              fun.fill(0, sigma, sigma + words + 1);
              fun.fill(0, previous, previous + words + 1);
              fun[sigma!] = 1;
              fun[previous] = 1;
              let sigmaLength = 1;
              let previousLength = 1;
              let degree = 0;
              let shift = 1;
              let discrepancy = 1;
              for (let n = 0; n < words; n++) {
                let delta = fun[syndromes + n]!;
                for (let i = 1; i <= degree; i++)
                  delta ^= mul(fun[sigma + i]!, fun[syndromes + n - i]!);
                if (!delta) {
                  shift++;
                  continue;
                }
                const coefficient = mul(delta, inv(discrepancy));
                // The copy loops overwrite every exposed slot in [0, nextLength).
                const nextLength = Math.max(sigmaLength, previousLength + shift);
                for (let i = 0; i < nextLength; i++)
                  fun[next + i] =
                    (i < sigmaLength ? fun[sigma + i] : 0)! ^
                    (i >= shift && i - shift < previousLength
                      ? mul(coefficient!, fun[previous + i - shift]!)
                      : 0)!;
                if (2 * degree <= n) {
                  fun.copyWithin(previous, sigma!, sigma + sigmaLength);
                  previousLength = sigmaLength;
                  degree = n + 1 - degree;
                  discrepancy = delta;
                  shift = 1;
                } else shift++;
                fun.copyWithin(sigma!, next, next + nextLength);
                sigmaLength = nextLength;
              }
              while (sigmaLength > 1 && !fun[sigma + sigmaLength - 1]) sigmaLength--;
              const errors = sigmaLength - 1;
              if (!errors || 2 * errors > words) break correct;
              // Berlekamp-Massey no longer needs its previous/next polynomials. Reuse them for the
              // simultaneously live evaluator and error-location arrays instead of retaining two.
              const omega = previous;
              fun.fill(0, omega, omega + words);
              for (let i = 0; i < sigmaLength; i++)
                for (let j = 0; i + j < words; j++)
                  fun[omega + i + j]! ^= mul(fun[sigma + i]!, fun[syndromes + j]!);
              const locations = next;
              let locationCount = 0;
              for (let i = 1; i < 256 && locationCount < errors; i++)
                if (!evalLow(fun, sigma!, sigmaLength, i)) fun[locations + locationCount++] = inv(i);
              if (locationCount !== errors) break correct;
              for (let i = 0; i < locationCount; i++) {
                const location = fun[locations + i];
                const blockPos = length - 1 - LOG[location!]!;
                if (blockPos < 0) break correct;
                const inverse = inv(location!);
                let denominator = 1;
                for (let j = 0; j < locationCount; j++)
                  if (i !== j) denominator = mul(denominator, 1 ^ mul(fun[locations + j]!, inverse!)!);
                blockBytes[offset + blockPos]! ^= mul(
                  evalLow(fun, omega, words!, inverse!),
                  inv(denominator)!
                );
              }
              corrected = true;
            }
            if (!corrected) {
              decoded = FAIL.rs;
              break format;
            }
            const end = offset + length - words;
            for (let i = offset; i < end; i++) data[pos++] = blockBytes[i]!;
          }
          decoded = this.decodePayload(data, dataLen, ver);
        }
        if (!(decoded instanceof Error)) break;
        formatValue = formatValue === first ? second : -1;
      }
    }
    return decoded;
  }

  // Project one global symbol or one alignment-lattice tile directly into
  // the scanner-owned maximum-version grid; adjacent tile regions never overlap.
  private projectQuad(
    s: Plane,
    map: Float64Array,
    size: number,
    left: number,
    right: number,
    top: number,
    bottom: number
  ): void {
    const { W, H, d, cut, sh, bw } = s;
    const grid = this.grid;
    const inverted = this.invertedProjection;
    const m0 = map[0]!;
    const m1 = map[1]!;
    const m2 = map[2]!;
    const m3 = map[3]!;
    const m4 = map[4]!;
    const m5 = map[5]!;
    const m6 = map[6]!;
    const m7 = map[7]!;
    const m8 = map[8]!;
    // read() unrolled: each row's homography terms are products of one module coordinate,
    // computed once per row and summed in read()'s order.
    for (let y = top; y < bottom; y++) {
      const my = y + 0.5;
      const rx = m1 * my;
      const ry = m4 * my;
      const rd = m7 * my;
      for (let x = left; x < right; x++) {
        const mx = x + 0.5;
        const den = m6 * mx + rd + m8;
        const px = Math.floor((m0 * mx + rx + m2) / den);
        const py = Math.floor((m3 * mx + ry + m5) / den);
        let value = 0;
        if (px >= 0 && py >= 0 && px < W && py < H) {
          const dark = d[py * W + px]! <= cut[(py >> sh) * bw + (px >> sh)]!;
          value = dark !== inverted ? 1 : 0;
        }
        grid[y * size + x] = value;
      }
    }
  }

  // Timing prefilter + global grid projection against one plane.
  private projectMap(s: Plane, map: Float64Array, size: number): Attempt {
    const ok = this.timing(s, map, size);
    if (ok) this.projectQuad(s, map, size, 0, size, 0, size);
    return ok ? this.decodeGrid(size) : FAIL.timing;
  }

  // Sample only timing and redundant version bits to gate expensive Version 7+ tiled projection.
  private confirm(s: Plane, map: Float64Array, size: number): boolean {
    let ok = this.timing(s, map, size);
    if (ok) {
      for (let i = 0; i < 18; i++) {
        const x = size - 11 + (i % 3);
        const y = (i / 3) | 0;
        this.grid[y * size + x] = this.read(s, map, x + 0.5, y + 0.5);
        this.grid[x * size + y] = this.read(s, map, y + 0.5, x + 0.5);
      }
      ok = checkVersion(this.grid, size);
    }
    return ok;
  }

  // One path for both polarities: inverted sampling flips read() and the aligner's dark color;
  // perspective state is cleared after every value-returning projection path.
  private projectWith(layer: ScannerLayer, triple: ScannerTriple, pitch: number): Attempt {
    const inverted = triple.inverted;
    this.invertedProjection = inverted;
    const p = layer.plane;
    const t = triple;
    const ctx = layer.context;
    let failed: Attempt = FAIL.dimension;
    project: {
      const { tl, tr, bl } = t;
      const ms = (tl.ms + tr.ms + bl.ms) / 3;
      const minMs = Math.min(tl.ms, tr.ms, bl.ms);
      const maxMs = Math.max(tl.ms, tr.ms, bl.ms);
      // Perspective changes apparent pitch across finders; use the matching edge's
      // endpoint pitches only when that variation is material.
      const ax = tr.x - tl.x;
      const ay = tr.y - tl.y;
      const bx = bl.x - tl.x;
      const by = bl.y - tl.y;
      const area = Math.abs(ax * by - ay * bx);
      const span = Math.max(Math.abs(ay), Math.abs(by));
      const medianMs = tl.ms + tr.ms + bl.ms - minMs - maxMs;
      const medianEst = span > 0 && medianMs > 0 ? area / (span * medianMs) + 7 : Infinity;
      const length = distance(tl, tr);
      const est = pitch
        ? length / pitch + 7
        : // 1.105, 10/9, 1.125, and 1.15 were tested; 10/9 is the best gain plateau.
          maxMs > (10 / 9) * minMs
          ? (length * 2) / (tl.ms + tr.ms) + 7
          : medianEst;
      const snapped = snapSize(est);
      const meanEst = span > 0 && ms > 0 ? area / (span * ms) + 7 : Infinity;
      const mean = snapSize(meanEst);
      // Module-size estimates drift under rotation and blur; try the neighbor
      // dimensions before giving up on the triple.
      for (let i = 0; i < 4; i++) {
        const size = i === 0 ? snapped : i === 1 ? mean : i === 2 ? snapped - 4 : snapped + 4;
        const estimate = i === 1 ? meanEst : est;
        if ((i > 0 && size === snapped) || (i > 1 && size === mean)) continue;
        if (
          size < 21 ||
          size > 177 ||
          // Reject estimates more than six modules from their snapped QR size.
          Math.abs(size - estimate) > 6
        )
          continue;
        this.decodedSize = size;
        this.reserve(size);
        // A located bottom-right alignment pattern upgrades the affine BR estimate to perspective.
        const f = 1 - (3.5 - 0.5) / (size - 7);
        const brEstX = tl.x + (tr.x - tl.x + bl.x - tl.x) * f;
        const brEstY = tl.y + (tr.y - tl.y + bl.y - tl.y) * f;
        let found = false;
        if (size >= 21 + 4) {
          if (inverted || !this.perspective(t, t.tl.ms, t.tr.ms, t.bl.ms))
            found = this.findBasicAlign(layer, brEstX, brEstY, ms);
          else {
            const ax = tr.x + bl.x - 2 * tl.x;
            const ay = tr.y + bl.y - 2 * tl.y;
            const scale = (ax * (brEstX - tl.x) + ay * (brEstY - tl.y)) / (ax * ax + ay * ay);
            const map = this.map;
            const predictedDen = (map[6]! + map[7]!) * scale + map[8]!;
            const dx = ((map[0]! + map[1]!) * scale + map[2]!) / predictedDen - brEstX;
            const dy = ((map[3]! + map[4]!) * scale + map[5]!) / predictedDen - brEstY;
            // Treat disagreement within three modules as measurement noise.
            if (dx * dx + dy * dy <= 9 * ms * ms)
              found = this.findBasicAlign(layer, brEstX, brEstY, ms);
            else {
              const tlMs = finderPitch(layer, tl);
              const trMs = finderPitch(layer, tr);
              const blMs = finderPitch(layer, bl);
              if (tlMs && trMs && blMs && this.perspective(t, tlMs, trMs, blMs)) {
                const side = (3.5 - 0.5) / (1 - scale);
                found = this.searchAlign(p, map, scale, side, 0, 0, 1, false);
              }
            }
          }
        }
        // Data can resemble an aligner; let Reed-Solomon try the affine estimate too.
        failed = FAIL.alignment;
        const attempts = found ? 2 : 1;
        for (let attempt = 0; attempt < attempts; attempt++) {
          const align = !attempt && found;
          const brX = align ? this.alignPoint.x : brEstX;
          const brY = align ? this.alignPoint.y : brEstY;
          const map = this.map;
          this.mapFinderQuad(map, size, t, brX, brY);
          const version = (size - 17) / 4;
          if (version < 7) {
            failed = this.projectMap(p, map, size);
            if (!(failed instanceof Error)) break project;
            // Blurred Versions 1--6 still require fine-plane sampling; tiled high-version logic
            // must not bypass it.
            if (this.upgrade(p, map, ctx)) {
              failed = this.projectMap(this.finePlane, this.to, size);
              // Keep the labeled exit success-gated; the pre-inline return was one statement.
              if (!(failed instanceof Error)) break project;
            }
          } else {
            const fine = this.upgrade(p, map, ctx);
            const sp = fine ? this.finePlane : p;
            const sm = fine ? this.to : map;
            // Confirm Version 7+'s redundant BCH word before paying for local alignment searches.
            let confirmed = this.confirm(sp, sm, size);
            if (!confirmed && fine) confirmed = this.confirm(p, map, size);
            if (confirmed) {
              tiles: {
                const count = this.setAlignments(version);
                const positions = this.tmp8;
                const nodes = this.tmp64;
                const located = this.tmp64;
                const last = positions[count - 1];
                const c = 0.5;
                let locatedCount = 0;
                for (let yi = 0; yi < count; yi++)
                  for (let xi = 0; xi < count; xi++) {
                    const x = positions[xi]!;
                    const y = positions[yi]!;
                    const overlapsFinder =
                      (x === 6 && (y === 6 || y === last)) || (x === last && y === 6);
                    // scale=c, side=1 preserves x + dx + q + 0.5 bit for bit.
                    const node = (yi * count + xi) * 2;
                    if (!overlapsFinder && this.searchAlign(sp, sm, c, 1, x!, y, c, true)) {
                      const pos = 7 * 7 * 2 + locatedCount * 4;
                      located[pos] = this.alignPoint.x;
                      located[pos + 1] = this.alignPoint.y;
                      located[pos + 2] = x + c;
                      located[pos + 3] = y + c;
                      locatedCount++;
                      nodes[node] = this.alignPoint.x;
                      nodes[node + 1] = this.alignPoint.y;
                    } else {
                      const q = mapPoint(sm, x + c, y + c);
                      nodes[node] = q.x;
                      nodes[node + 1] = q.y;
                    }
                  }
                if (!locatedCount) {
                  failed = FAIL.alignment;
                  break tiles;
                }
                for (let yi = 0; yi < count - 1; yi++)
                  for (let xi = 0; xi < count - 1; xi++) {
                    const left = positions[xi]!;
                    const right = positions[xi + 1]!;
                    const top = positions[yi]!;
                    const bottom = positions[yi + 1]!;
                    const tlNode = (yi * count + xi) * 2;
                    const trNode = tlNode + 2;
                    const blNode = ((yi + 1) * count + xi) * 2;
                    const brNode = blNode + 2;
                    const tile = this.map;
                    packQuad(
                      this.from,
                      left + c,
                      top + c,
                      right + c,
                      top + c,
                      right + c,
                      bottom + c,
                      left + c,
                      bottom + c
                    );
                    packQuad(
                      this.to,
                      nodes[tlNode]!,
                      nodes[tlNode + 1]!,
                      nodes[trNode]!,
                      nodes[trNode + 1]!,
                      nodes[brNode]!,
                      nodes[brNode + 1]!,
                      nodes[blNode]!,
                      nodes[blNode + 1]!
                    );
                    this.mapQuad(tile);
                    this.projectQuad(
                      sp,
                      tile,
                      size,
                      xi ? left : 0,
                      xi === count - 2 ? size : right,
                      yi ? top : 0,
                      yi === count - 2 ? size : bottom
                    );
                  }
                failed = this.decodeGrid(size);
              }
              if (!(failed instanceof Error)) {
                break project;
              }
              // A false local alignment can corrupt a valid global projection; rebuild that grid.
              failed = this.projectMap(sp, sm, size);
              if (!(failed instanceof Error)) break project;
              if (fine) {
                failed = this.projectMap(p, map, size);
                if (!(failed instanceof Error)) break project;
              }
            } else failed = FAIL.version;
          }
        }
      }
    }
    this.invertedProjection = false;
    return failed;
  }

  // Lazily build pyramid stages, then try one mandatory and any budgeted retry triples.
  private scan(): DecodeResult {
    if (!this.staged) throw new Panic('decode before addImage', undefined);
    const layers = this.layers as ScannerLayer[];
    let failed = FAIL.finder;
    if (!this.resized) {
      for (let i = 1; i < layers.length; i++) {
        const layer = layers[i]!;
        if (!layer.used) break;
        const src = layers[i - 1]!.luma;
        const dst = layer.luma;
        const width = layers[i - 1]!.width;
        const rows = layer.height;
        for (let y = 0; y < layer.height; y += rows) {
          scanRows.resize(src, dst, width, layer.width, y, Math.min(layer.height, y + rows));
        }
      }
      this.resized = true;
    }
    // One walk, cheap coarse layers before native. Round 0 is the mandatory pass: budget-free
    // and committed to pickSet's triple (a layer without a pickable set gets no mandatory
    // attempt. Later rounds pop scheduled retries — nextSet skips
    // the pick's id bag, so first-attempt dedup needs no schedule bookkeeping — and only
    // they consume effort or the wall-time budget.
    walk: for (let mandatory = true; ; mandatory = false) {
      let attempted = false;
      for (let i = layers.length - 1; i >= 0; i--) {
        if (
          !mandatory &&
          (!this.retries ||
            (this.timeLimit !== Infinity && Date.now() - this.retryStart >= this.timeLimit))
        )
          break walk;
        const layer = layers[i]!;
        if (!layer.used || !layer.search) continue;
        /**
         * The frame reader has already written grayscale luma. Keeping thresholding on that plane
         * avoids packed-color conversion in the dominant camera path.
         */
        if (!layer.found) {
          const bHeight = layer.blockHeight;
          const blockRows = bHeight;
          for (let y = 0; y < bHeight; y += blockRows) {
            scanRows.blocks(layer!, y, Math.min(bHeight, y + blockRows));
          }
          const matrix = layer.bitmap;
          matrix.fill(0, 0, layer.words * layer.height);
          for (let y = 0; y < bHeight; y += blockRows) {
            scanRows.bitmap(layer!, y, Math.min(bHeight, y + blockRows));
          }
          layer.patternCount = 0;
          // Scan every other row; cross-checking recovers the center on both axes.
          const finderRows = layer.height;
          for (let y = 0; y < layer.height; y += finderRows) {
            scanRows.find(layer!, y, Math.min(layer.height, y + finderRows));
          }
          layer.found = true;
        }
        let triple: ScannerTriple | undefined;
        if (mandatory) {
          // Rank both polarities independently of the retry schedule: a shared score lost ~30%
          // of video decodes, and bounded neighbor selection can omit a large symbol's triple.
          this.exclude(layer!);
          const ordinary = this.pickPolarity(layer!, 0);
          const inverted = this.pickPolarity(layer!, 1);
          if (ordinary || inverted) {
            const state = this.tmp64;
            const pts = layer.patterns;
            let polarity = 0;
            if (inverted) {
              const ordConfidence = ordinary
                ? pts[state[0]! * 4 + 3]! + pts[state[1]! * 4 + 3]! + pts[state[2]! * 4 + 3]!
                : 0;
              const invConfidence =
                pts[state[4]! * 4 + 3]! + pts[state[5]! * 4 + 3]! + pts[state[6]! * 4 + 3]!;
              // Geometry alone favors well-formed false crosses; a small evidence prior keeps
              // weak true crosses competitive.
              if (!ordinary || (state[7]! + 0.1) * ordConfidence < (state[3]! + 0.1) * invConfidence)
                polarity = 1;
            }
            const base = polarity * 4;
            const w0 = state[base]! | 0;
            const w1 = state[base + 1]! | 0;
            const w2 = state[base + 2]! | 0;
            layer.pickSum = w0 + w1 + w2;
            layer.pickLo = Math.min(w0, w1, w2);
            layer.pickHi = Math.max(w0, w1, w2);
            triple = this.makeTriple(layer!, w0, w1, w2);
            triple.inverted = polarity === 1;
          }
        } else {
          schedule: {
            if (layer.setsReady) break schedule;
            layer.setsReady = true;
            layer.setCount = 0;
            layer.setCursor = 0;
            let eligible = 0;
            for (let i = 0; i < layer.patternCount; i++) {
              if (layer.inverted[i]! & 2) continue;
              eligible++;
            }
            if (eligible < 3) break schedule;
            const pts = layer.patterns;
            const neighbors = this.tmp32;
            const useFilters = eligible > 5;
            for (let i = 0; i < layer.patternCount - 2; i++) {
              const state = layer.inverted[i]!;
              if (state & 2) continue;
              const inverted = !!(state & 1);
              const p0 = i * 4;
              // A 1.5 scale allowance retains the largest legal perspective dimension.
              const maxDistance = pts[p0 + 2]! * 177 * 1.5;
              const maxDistance2 = maxDistance * maxDistance;
              let count = 0;
              for (let index = i + 1; index < layer.patternCount; index++) {
                const otherState = layer.inverted[index]!;
                if (otherState & 2 || !!(otherState & 1) !== inverted) continue;
                const pos = index * 4;
                const smallest = Math.min(pts[p0 + 2]!, pts[pos + 2]!);
                const largest = Math.max(pts[p0 + 2]!, pts[pos + 2]!);
                // The measured pitch is fractional; two pixels of full-finder slack keep an exact
                // 2:1 perspective ratio inside the floating-point boundary.
                if (
                  useFilters &&
                  // The 2.4 ratio preserves upper-layer-confirmed perspective triples.
                  largest > 2.4 * smallest + 2 / 7
                )
                  continue;
                const dx = pts[p0]! - pts[pos]!;
                const dy = pts[p0 + 1]! - pts[pos + 1]!;
                const distance = dx * dx + dy * dy;
                if (distance > maxDistance2) continue;
                // A distant high-confidence finder can be the squeezed leg of a perspective QR;
                // prefer evidence-adjusted distance when bounding the local neighborhood.
                const rank = distance / pts[pos + 3]!;
                count = this.retain(index, rank, count, 15);
              }
              for (let u = 0; u < count - 1; u++) {
                const i1 = neighbors[u]!;
                const p1 = i1 * 4;
                const d01 = dist2(pts, p0, p1);
                for (let v = u + 1; v < count; v++) {
                  const i2 = neighbors[v]!;
                  const p2 = i2 * 4;
                  const d12 = dist2(pts, p1, p2);
                  const d02 = dist2(pts, p0, p2);
                  const a = Math.min(d01, d12, d02);
                  const c = Math.max(d01, d12, d02);
                  const b = d01 + d12 + d02 - a - c;
                  if (!a || !b || (useFilters && (a > 4 * b || b > 4 * a))) continue;
                  const da = Math.sqrt(a);
                  const db = Math.sqrt(b);
                  const moduleCount =
                    (da + db) / (2 * ((pts[p0 + 2]! + pts[p1 + 2]! + pts[p2 + 2]!) / 3)) + 7;
                  if (
                    // Center-line pitch can overestimate small finders; allow 0.8..1.5 scaling.
                    moduleCount < 21 * 0.8 ||
                    moduleCount > 177 * 1.5
                  )
                    continue;
                  const cosine = (a + b - c) / (2 * Math.sqrt(a * b));
                  // Accept finder legs spanning 60 through 120 degrees.
                  if (useFilters && Math.abs(cosine) > 0.5) continue;
                  // Row hits grow with finder size. Normalize distance by that evidence so
                  // a large perspective symbol survives the fixed set cap.
                  // This compactness rank orders RETRIES only; pickSet() chooses the mandatory
                  // attempt (compactness alone commits to dense-data pseudo-triples).
                  const confidence = pts[p0 + 3]! + pts[p1 + 3]! + pts[p2 + 3]!;
                  const score = (da + db + Math.abs(da - db)) / confidence;
                  retain: {
                    const sets = layer.sets;
                    let index = layer.setCount;
                    if (index < 256) layer.setCount++;
                    else {
                      if (score >= sets[0]!) break retain;
                      index = 0;
                    }
                    const pos = index * 5;
                    sets[pos] = score;
                    sets[pos + 1] = +inverted;
                    sets[pos + 2] = i;
                    sets[pos + 3] = i1!;
                    sets[pos + 4] = i2!;
                    // A completed sift-up satisfies the root comparison. Falling through to the
                    // root sift-down acts like an early return and keeps both exits in one loop.
                    while (index) {
                      const parent = (index - 1) >> 1;
                      if (sets[parent * 5]! >= sets[index * 5]!) break retain;
                      swapSet(layer!, parent, index);
                      index = parent;
                    }
                    siftDown(layer!, layer.setCount);
                  }
                }
              }
            }
            for (let end = layer.setCount - 1; end > 0; end--) {
              swapSet(layer!, 0, end);
              siftDown(layer!, end);
            }
          }
          const sets = layer.sets;
          while (layer.setCursor < layer.setCount) {
            const pos = layer.setCursor++ * 5;
            const i0 = sets[pos + 2]! | 0;
            const i1 = sets[pos + 3]! | 0;
            const i2 = sets[pos + 4]! | 0;
            if (layer.inverted[i0]! & 2 || layer.inverted[i1]! & 2 || layer.inverted[i2]! & 2)
              continue;
            // The round-0 pick may sit anywhere in the schedule (or nowhere); skip its id bag.
            if (
              i0 + i1 + i2 === layer.pickSum &&
              Math.min(i0, i1, i2) === layer.pickLo &&
              Math.max(i0, i1, i2) === layer.pickHi
            )
              continue;
            triple = this.makeTriple(layer!, i0, i1, i2);
            triple.inverted = !!sets[pos + 1];
            break;
          }
        }
        if (!triple) {
          continue;
        }
        if (!mandatory && this.retries !== Infinity) this.retries--;
        attempted = true;
        // Large blurred symbols get template-fit refinement first; other projection failures
        // retry once after a cross refinement pass.
        let pitch =
          !this.blocked && Math.abs(triple.tr.y - triple.tl.y) > Math.abs(triple.tr.x - triple.tl.x)
            ? edgePitch(layer!, triple.tl, triple.tr, triple.inverted)
            : 0;
        const fit = !!(pitch && distance(triple.tl, triple.tr) / pitch + 7 >= 21 + (7 - 1) * 4);
        if (fit) {
          fitPattern(layer!, triple.tl, triple.inverted);
          fitPattern(layer!, triple.tr, triple.inverted);
          fitPattern(layer!, triple.bl, triple.inverted);
          refineTriple(layer!, triple);
          pitch = edgePitch(layer!, triple.tl, triple.tr, triple.inverted);
        }
        let done = this.projectWith(layer!, triple, pitch);
        if (done instanceof Error && !fit && refineTriple(layer!, triple))
          done = this.projectWith(layer!, triple, pitch);
        const result = done;
        if (!(done instanceof Error)) {
          const padding = 3.5 / (this.decodedSize - 7);
          const p = layer.patterns;
          const tl = 4 * triple.tlIndex;
          const tr = 4 * triple.trIndex;
          const bl = 4 * triple.blIndex;
          // Retain the projected QR region in its dead finder records instead of allocating.
          p[tl] = triple.tl.x;
          p[tl + 1] = triple.tl.y;
          p[tl + 2] = triple.trIndex;
          p[tl + 3] = triple.blIndex;
          p[tr] = triple.tr.x;
          p[tr + 1] = triple.tr.y;
          p[tr + 2] = padding;
          p[bl] = triple.bl.x;
          p[bl + 1] = triple.bl.y;
          if (!(layer.inverted[triple.tlIndex]! & 2)) this.blocked++;
          if (!(layer.inverted[triple.trIndex]! & 2)) this.blocked++;
          if (!(layer.inverted[triple.blIndex]! & 2)) this.blocked++;
          layer.inverted[triple.tlIndex]! |= 2 | 4;
          layer.inverted[triple.trIndex]! |= 2 | 8;
          layer.inverted[triple.blIndex]! |= 2 | 8;
          for (const source of layers) {
            if (!source.found) continue;
            this.exclude(source);
          }
        }
        if (!(result instanceof Error)) return result;
        failed = result;
      }
      if (!mandatory && !attempted) break;
    }
    return failed;
  }

  decode(): DecodeResult {
    this.retryStart = Date.now();
    this.retries = this.effort === Infinity ? Infinity : this.effort - 1;
    return this.scan();
  }
}

/**
 * Decode the first QR through the fixed coarse-to-fine pyramid scan.
 * Fails with `InvalidImage` for a malformed image or options, and `NotFound` when no code is read.
 */
export const decodeQR = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Qr.decode"))(function* (img: Image, opts: DecodeOpts = {}) {
  const op = this.name;
  const optsError = checkOpts(opts);
  if (optsError !== undefined) return yield* new InvalidImage({ message: `${op}: ${optsError}`, cause: undefined });
  const format = checkImage(img);
  if (typeof format === 'string') return yield* new InvalidImage({ message: `${op}: ${format}`, cause: undefined });
  const scanner = new QRScanner({ ...opts, maxSize: { height: img.height, width: img.width } });
  try {
    scanner.addImage(img, format);
    const result = scanner.decode();
    if (result instanceof Error) return yield* new NotFound({ message: `${op}: ${result.message}` });
    return result;
  } catch (error) {
    // Control flow: the finder table overflowed on a noisy frame, which is a miss.
    if (error instanceof FinderOverflow) return yield* new NotFound({ message: `${op}: ${error.message}` });
    throw error;
  } finally {
    scanner.clean();
  }
});
