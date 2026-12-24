/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen). Contains code derived from ZXing (Apache-2.0).
 */
//! Binarization and finder pattern detection over the grayscale pyramid.

use crate::geometry::{Pattern, distance};
use crate::math::{ceil, round, sqrt};
use core::ptr::{dangling_mut, slice_from_raw_parts_mut};
use core::slice::{from_raw_parts, from_raw_parts_mut};

/// The image and up to three halvings of it.
pub const LAYERS: usize = 4;
/// Layers after the first need this many pixels on the shorter side.
const MIN_SIDE: usize = 64;
/// Retry triples kept per layer.
const SETS: usize = 256;
/// Cap for `Layer::run` that never applies.
const FAR: i32 = i32::MAX;

/// Luma with the threshold grid it is read through. `sh` is 3 for the layer that owns the grid and
/// grows when the native luma is read through a smaller layer's thresholds.
#[derive(Clone, Copy)]
pub struct Plane {
    pub luma: &'static [u8],
    pub cuts: &'static [u8],
    pub w: usize,
    pub h: usize,
    pub bw: usize,
    pub sh: usize,
}

/// A finder candidate: the mean of the crosses found around it.
#[derive(Clone, Copy)]
pub struct Finder {
    pub at: Pattern,
    /// How many rows hit it. An integer, kept as f64 for the arithmetic it goes into.
    pub hits: f64,
    /// Light on dark.
    pub inverted: bool,
}

/// Three finders to try, best score first.
#[derive(Clone, Copy)]
struct Set {
    score: f64,
    ids: [usize; 3],
}

#[derive(Clone, Copy)]
pub struct Triple {
    pub tl: Pattern,
    pub tr: Pattern,
    pub bl: Pattern,
    pub inverted: bool,
}

pub struct Layer {
    pub plane: Plane,
    /// One bit per pixel, 1 for dark, `words` per row.
    bitmap: &'static [u32],
    words: usize,
    /// Where the bitmap goes, with the blocks and cuts behind it.
    scratch: usize,
    /// Room for one finder per 7x7 cell; the first `count` are written.
    finders: *mut [Finder],
    count: usize,
    sets: [Set; SETS],
    set_count: usize,
    set_cursor: usize,
    sets_ready: bool,
    /// The finders of the mandatory attempt, which retries skip.
    pub pick: [usize; 3],
}

/// A quotient rounded up. Smaller than `div_ceil`.
pub fn ceil_div(n: usize, by: usize) -> usize {
    (n + by - 1) / by
}

/// Finders a layer has room for: one per 7x7 cell.
fn cells(w: usize, h: usize) -> usize {
    ceil_div(w, 7) * ceil_div(h, 7)
}

/// Bytes of the packed bitmap, with room for the two-byte write at the end of the last row.
fn bitmap_size(w: usize, h: usize) -> usize {
    ceil_div(w, 32) * h * 4 + 4
}

fn blocks(w: usize, h: usize) -> usize {
    ceil_div(w, 8) * ceil_div(h, 8)
}

/// Bytes of a layer: finders, bitmap, blocks, cuts and luma, in this order. Finders need an
/// alignment of 8, the bitmap one of 4. The first layer has its luma elsewhere, but counts it.
fn layer_size(w: usize, h: usize) -> usize {
    (cells(w, h) * size_of::<Finder>() + bitmap_size(w, h) + 2 * blocks(w, h) + w * h).next_multiple_of(16)
}

/// Calls `each(index, width, height)` for the layers of an image.
fn pyramid(mut w: usize, mut h: usize, mut each: impl FnMut(usize, usize, usize)) {
    for i in 0..LAYERS {
        if i > 0 && w.min(h) < MIN_SIDE {
            break;
        }
        each(i, w, h);
        w >>= 1;
        h >>= 1;
    }
}

/// Bytes needed after the luma plane.
pub fn scratch_size(width: usize, height: usize) -> usize {
    let mut total = 0;
    pyramid(width, height, |_, w, h| total += layer_size(w, h));
    total
}

/// Lay out the pyramid behind the luma plane and fill in the smaller images. Returns the number of
/// layers.
pub fn build(layers: &mut [Layer; LAYERS], luma: &'static [u8], width: usize, height: usize) -> usize {
    let mut count = 0;
    let mut scratch = (luma.as_ptr() as usize + luma.len()).next_multiple_of(16);
    let mut above = luma;
    pyramid(width, height, |i, w, h| {
        let bitmap = scratch + cells(w, h) * size_of::<Finder>();
        if i > 0 {
            let at = bitmap + bitmap_size(w, h) + 2 * blocks(w, h);
            // SAFETY: `scratch_size` reserved this range, and no other part of the layout covers it.
            let small = unsafe { from_raw_parts_mut(at as *mut u8, w * h) };
            halve(above, small, layers[i - 1].plane.w, w, h);
            above = small;
        }
        let layer = &mut layers[i];
        layer.finders = slice_from_raw_parts_mut(scratch as *mut Finder, cells(w, h));
        layer.scratch = bitmap;
        layer.plane = Plane { luma: above, cuts: &[], w, h, bw: ceil_div(w, 8), sh: 3 };
        layer.words = ceil_div(w, 32);
        layer.count = 0;
        layer.set_count = 0;
        layer.set_cursor = 0;
        layer.sets_ready = false;
        layer.pick = [0; 3];
        scratch += layer_size(w, h);
        count = i + 1;
    });
    count
}

/// Four 16-bit lanes in a word.
const ONES: u64 = 0x0001_0001_0001_0001;
const BYTES: u64 = 0x00ff_00ff_00ff_00ff;

/// Halve an image with a 2x2 box filter.
fn halve(src: &[u8], dst: &mut [u8], width: usize, w: usize, h: usize) {
    for y in 0..h {
        let rows = &src[2 * y * width..][..2 * width];
        let (a, b) = rows.split_at(width);
        let out = &mut dst[y * w..][..w];
        let pairs = a.chunks_exact(8).zip(b.chunks_exact(8));
        let mut wide = out.chunks_exact_mut(4);
        for ((a, b), out) in pairs.zip(&mut wide) {
            let (a, b) = (word(a), word(b));
            let sum = (a & BYTES) + (b & BYTES) + ((a >> 8) & BYTES) + ((b >> 8) & BYTES) + 2 * ONES;
            let v = (sum >> 2) & BYTES;
            let v = v | v >> 8;
            out.copy_from_slice(&((v & 0xffff) as u32 | ((v >> 16) as u32 & 0xffff_0000)).to_le_bytes());
        }
        for x in w & !3..w {
            let sum = a[2 * x] as u32 + a[2 * x + 1] as u32 + b[2 * x] as u32 + b[2 * x + 1] as u32;
            out[x] = ((sum + 2) >> 2) as u8;
        }
    }
}

/// The eight bytes of a slice of eight.
fn word(bytes: &[u8]) -> u64 {
    bytes.first_chunk().map_or(0, |b| u64::from_le_bytes(*b))
}

/// The smaller and the larger value of each lane. Lanes hold bytes.
fn order(a: u64, b: u64) -> (u64, u64) {
    let ge = ((a | ONES << 8) - b) & ONES << 8;
    let mask = ge - (ge >> 8);
    let swap = (a ^ b) & mask;
    (a ^ swap, b ^ swap)
}

impl Layer {
    pub const EMPTY: Layer = Layer {
        plane: Plane { luma: &[], cuts: &[], w: 0, h: 0, bw: 0, sh: 3 },
        bitmap: &[],
        words: 0,
        scratch: 0,
        finders: slice_from_raw_parts_mut(dangling_mut(), 0),
        count: 0,
        sets: [Set { score: 0.0, ids: [0; 3] }; SETS],
        set_count: 0,
        set_cursor: 0,
        sets_ready: false,
        pick: [0; 3],
    };

    pub fn finders(&self) -> &[Finder] {
        // SAFETY: `scratch_size` reserved the records, aligned to 16. `candidate` keeps `count` within
        // them and writes each record before counting it.
        unsafe { from_raw_parts(self.finders.cast(), self.count) }
    }

    /// Threshold the layer: a local threshold per 8x8 block, smoothed over 5x5 blocks.
    pub fn binarize(&mut self) {
        let Plane { luma, w, h, bw, .. } = self.plane;
        let bh = ceil_div(h, 8);
        let bitmap_size = bitmap_size(w, h);
        let at = self.scratch;
        // SAFETY: `scratch_size` reserved these ranges and they do not overlap. The previous image's
        // `bitmap` and `cuts` were dropped by `build` or are replaced below before anything reads them.
        let (bitmap, blocks, cuts) = unsafe {
            (
                from_raw_parts_mut(at as *mut u8, bitmap_size),
                from_raw_parts_mut((at + bitmap_size) as *mut u8, bw * bh),
                from_raw_parts_mut((at + bitmap_size + bw * bh) as *mut u8, bw * bh),
            )
        };
        for y in 0..bh {
            let top = (y * 8).min(h - 8) * w;
            for x in 0..bw {
                let mut at = top + (x * 8).min(w - 8);
                let (mut sum, mut lo, mut hi) = (0, BYTES, 0);
                for _ in 0..8 {
                    let v = word(&luma[at..at + 8]);
                    let (a, b) = (v & BYTES, (v >> 8) & BYTES);
                    sum += a + b;
                    let (a, b) = order(a, b);
                    lo = order(lo, a).0;
                    hi = order(hi, b).1;
                    at += w;
                }
                let lanes = |v: u64| [v as u16, (v >> 16) as u16, (v >> 32) as u16, (v >> 48) as u16];
                let sum: u32 = lanes(sum).iter().map(|&n| n as u32).sum();
                let min = lanes(lo).into_iter().fold(255, u16::min) as u32;
                let max = lanes(hi).into_iter().fold(0, u16::max) as u32;
                let mut average = sum / 64;
                // Low-contrast blocks use the darkest sample, or their neighbors' threshold, to
                // avoid erasing faint modules.
                if max - min <= 24 {
                    average = min / 2;
                    if y > 0 && x > 0 {
                        let above = (y - 1) * bw + x;
                        let previous = 2 * blocks[above] as u32 + blocks[y * bw + x - 1] as u32 + blocks[above - 1] as u32;
                        if 4 * min < previous {
                            average = previous / 4;
                        }
                    }
                }
                blocks[y * bw + x] = average as u8;
            }
        }
        for y in 0..bh {
            let top = (y * 8).min(h - 8);
            // The window stays inside the image. In one narrower than five blocks it wraps into the
            // next rows, and past the last block nothing counts as dark; the TypeScript does the same.
            let first = y.min(bh - 3).max(2) - 2;
            let column = |x: usize| -> i32 {
                (first..first + 5).map(|y| blocks.get(y * bw + x).map_or(-0xffff, |&b| b as i32)).sum()
            };
            let mut sum: i32 = (0..5).map(column).sum();
            for x in 0..bw {
                if x > 2 && x + 3 <= bw {
                    sum += column(x + 2) - column(x - 3);
                }
                let cut = if sum < 0 { -1 } else { sum / 25 };
                cuts[y * bw + x] = cut.max(0) as u8;
                let left = (x * 8).min(w - 8);
                let mut at = top * w + left;
                let mut to = top * self.words * 4 + left / 8;
                let shift = left % 8;
                // (cut + 256) - v has bit 8 set exactly when v <= cut, and no lane borrows.
                let lanes = (cut + 256) as u64 * ONES;
                for _ in 0..8 {
                    let v = word(&luma[at..at + 8]);
                    let a = (lanes - (v & BYTES)) >> 8 & ONES;
                    let b = (lanes - (v >> 8 & BYTES)) & ONES << 8;
                    // One bit from each byte, gathered in the top byte.
                    let bits = (a | b).wrapping_mul(0x0102_0408_1020_4080) >> 56;
                    if shift == 0 {
                        bitmap[to] = bits as u8;
                    } else if let Some(pair) = bitmap[to..].first_chunk_mut() {
                        let old = u16::from_le_bytes(*pair) & !(0xff << shift);
                        *pair = (old | (bits as u16) << shift).to_le_bytes();
                    }
                    at += w;
                    to += self.words * 4;
                }
            }
        }
        // SAFETY: the bytes written above, not written again until the next image.
        self.bitmap = unsafe { from_raw_parts(at as *const u32, self.words * h) };
        self.plane.cuts = cuts;
    }

    /// Consecutive pixels of one color from (x, y) inclusive, stepping by (dx, dy). Stops at the
    /// border, or once the count passes `cap`.
    pub fn run(&self, mut x: i32, mut y: i32, dx: i32, dy: i32, dark: bool, cap: i32) -> i32 {
        let mut n = 0;
        while (x as u32) < self.plane.w as u32 && (y as u32) < self.plane.h as u32 && n <= cap {
            let word = self.bitmap[y as usize * self.words + (x as usize >> 5)];
            if (word >> (x & 31) & 1 == 1) != dark {
                break;
            }
            n += 1;
            x += dx;
            y += dy;
        }
        n
    }

    /// Check for 1:1:3:1:1 runs through (cx, cy) along (dx, dy). Returns the center on that axis and
    /// the module size.
    #[inline(never)]
    fn cross(&self, cx: i32, cy: i32, dx: i32, dy: i32, max: f64, inverted: bool) -> Option<(f64, f64)> {
        let max = max as i32;
        let run = |at: i32, sign: i32, dark: bool, cap: i32| {
            self.run(cx + dx * at, cy + dy * at, dx * sign, dy * sign, dark, cap)
        };
        let back = run(0, -1, !inverted, FAR);
        let forward = run(1, 1, !inverted, FAR);
        let r2 = back + forward;
        // `ratio` needs a center longer than both neighbors, so most misses end early.
        if r2 < 2 {
            return None;
        }
        let r1 = run(-back, -1, inverted, max);
        if r1 >= r2 {
            return None;
        }
        let r0 = run(-back - r1, -1, !inverted, max);
        if r0 >= r2 {
            return None;
        }
        let r3 = run(1 + forward, 1, inverted, max);
        if r3 >= r2 {
            return None;
        }
        let r4 = run(1 + forward + r3, 1, !inverted, max);
        let ms = ratio([r0, r1, r2, r3, r4])?;
        let start = (if dx != 0 { cx } else { cy }) - back;
        Some(((start + 1) as f64 + r2 as f64 / 2.0, ms))
    }

    fn vertical(&self, at: &Pattern, inverted: bool) -> Option<(f64, f64)> {
        self.cross(round(at.x), round(at.y), 0, 1, 3.0 * at.ms, inverted)
    }

    /// Recenter a finder vertically, then horizontally. Returns how far it moved.
    fn refine(&self, at: &mut Pattern, inverted: bool) -> Option<f64> {
        let (y, _) = self.vertical(at, inverted)?;
        let (x, _) = self.cross(round(at.x), round(y), 1, 0, 3.0 * at.ms, inverted)?;
        let movement = (x - at.x).abs() + (y - at.y).abs();
        at.x = x;
        at.y = y;
        Some(movement)
    }

    /// Refine all three centers. Returns whether all fit and any of them moved.
    pub fn refine_triple(&self, t: &mut Triple) -> bool {
        let mut moved = 0.0;
        for at in [&mut t.tl, &mut t.tr, &mut t.bl] {
            let Some(movement) = self.refine(at, t.inverted) else { return false };
            moved += movement;
        }
        moved > 0.0
    }

    /// Fit a grayscale finder template on each axis around a finder center.
    pub fn fit(&self, at: &mut Pattern, inverted: bool) {
        at.x = self.fit_axis(at.x, at.y, at.ms, false, inverted);
        at.y = self.fit_axis(at.y, at.x, at.ms, true, inverted);
    }

    fn fit_axis(&self, center: f64, other: f64, ms: f64, vertical: bool, inverted: bool) -> f64 {
        let radius = ceil(ms) as i32;
        let middle = round(center);
        let mut best = center;
        let mut best_score = f64::NEG_INFINITY;
        for candidate in middle - radius..=middle + radius {
            for scale in (5..=15).step_by(2) {
                let pitch = ms * scale as f64 / 10.0;
                let reach = round(pitch / 2.0);
                let side = ceil(3.5 * pitch) as i32;
                // Sum and count of the pixels expected light and dark.
                let mut totals = [(0, 0); 2];
                for along in -side..=side {
                    let module = (along as f64 / pitch).abs();
                    let dark = module < 1.5 || module >= 2.5;
                    for across in -reach..=reach {
                        let a = candidate + along;
                        let b = round(other + across as f64);
                        let (x, y) = if vertical { (b, a) } else { (a, b) };
                        if x < 0 || y < 0 || x as usize >= self.plane.w || y as usize >= self.plane.h {
                            continue;
                        }
                        let total = &mut totals[dark as usize];
                        total.0 += self.plane.luma[y as usize * self.plane.w + x as usize] as i32;
                        total.1 += 1;
                    }
                }
                // 0 / 0 gives NaN, which never wins.
                let mean = |(sum, count): (i32, i32)| sum as f64 / count as f64;
                let mut score = mean(totals[0]) - mean(totals[1]);
                if inverted {
                    score = -score;
                }
                if score > best_score {
                    best = candidate as f64;
                    best_score = score;
                }
            }
        }
        best
    }

    /// Module size from the horizontal and vertical runs through a finder, or 0.
    pub fn finder_pitch(&self, at: &Pattern) -> f64 {
        self.vertical(at, false).map_or(0.0, |(_, vertical)| sqrt(at.ms * vertical))
    }

    /// Mean module size of two finders along the edge between them, or 0.
    pub fn edge_pitch(&self, first: &Pattern, second: &Pattern, inverted: bool) -> f64 {
        let dx = second.x - first.x;
        let dy = second.y - first.y;
        let length = distance(first, second);
        if length == 0.0 {
            return 0.0;
        }
        let pitch = |at: &Pattern| {
            let (_, vertical) = self.vertical(at, inverted)?;
            let (a, b) = (dx / length * at.ms, dy / length * vertical);
            Some(sqrt(a * a + b * b))
        };
        match (pitch(first), pitch(second)) {
            (Some(a), Some(b)) => (a + b) / 2.0,
            _ => 0.0,
        }
    }

    /// Find finder patterns in every second row and merge the hits. Returns false if there are more
    /// candidates than 7x7 cells: the image is noise.
    pub fn find(&mut self) -> bool {
        let width = self.plane.w;
        self.count = 0;
        for y in (0..self.plane.h).step_by(2) {
            let start = y * self.words;
            let row = &self.bitmap[start..start + self.words];
            let mut runs = [0; 5];
            let mut seen = 0;
            let mut x = 0;
            let mut dark = row[0] & 1 == 1;
            while x < width {
                let from = x;
                while let Some(&word) = row.get(x >> 5) {
                    // Bits set where the run ends. The bits past the last pixel do not matter.
                    let stops = if dark { !word } else { word } >> (x & 31);
                    if stops != 0 {
                        x += stops.trailing_zeros() as usize;
                        break;
                    }
                    x = (x | 31) + 1;
                }
                x = x.min(width);
                runs = [runs[1], runs[2], runs[3], runs[4], (x - from) as i32];
                seen += 1;
                // The window ends with the run just read, so its center has the same color.
                if seen >= 5 && runs[2] > runs[1] && runs[2] > runs[3] && !self.candidate(runs, x as i32, y as i32, !dark) {
                    return false;
                }
                dark = !dark;
            }
        }
        true
    }

    /// Check five runs that end at `end` and record the finder they cross. Returns false if there is
    /// no room for it.
    fn candidate(&mut self, runs: [i32; 5], end: i32, y: i32, inverted: bool) -> bool {
        let Some(ms) = ratio(runs) else { return true };
        let limit = ms * 3.0;
        let cx = end - runs[4] - runs[3] - runs[2] + (runs[2] + 1) / 2;
        let Some((cy, _)) = self.cross(cx, y, 0, 1, limit, inverted) else { return true };
        let Some((x, _)) = self.cross(cx, round(cy), 1, 0, limit, inverted) else { return true };
        // SAFETY: as in `finders`; `self` is borrowed mutably, so this is the only reference.
        for f in unsafe { from_raw_parts_mut(self.finders.cast::<Finder>(), self.count) } {
            // Hits within two modules belong to the same finder.
            if f.inverted == inverted && (f.at.x - x).abs() < 2.0 * ms && (f.at.y - cy).abs() < 2.0 * ms {
                let hits = f.hits + 1.0;
                f.at.x = (f.at.x * f.hits + x) / hits;
                f.at.y = (f.at.y * f.hits + cy) / hits;
                f.at.ms = (f.at.ms * f.hits + ms) / hits;
                f.hits = hits;
                return true;
            }
        }
        if self.count >= self.finders.len() {
            return false;
        }
        // SAFETY: inside the reserved records, as just checked.
        unsafe {
            self.finders.cast::<Finder>().add(self.count).write(Finder { at: Pattern { x, y: cy, ms }, hits: 1.0, inverted });
        }
        self.count += 1;
        true
    }

    /// Squared distance between two finders.
    pub fn dist2(&self, a: usize, b: usize) -> f64 {
        let (a, b) = (&self.finders()[a].at, &self.finders()[b].at);
        (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)
    }

    /// Assign three finders to corners: the longest side is opposite the top left one, and the
    /// order is clockwise.
    pub fn triple(&self, [i0, i1, i2]: [usize; 3]) -> Triple {
        let (d01, d12, d02) = (self.dist2(i0, i1), self.dist2(i1, i2), self.dist2(i0, i2));
        let [tl, mut bl, mut tr] = if d12 >= d01 && d12 >= d02 {
            [i0, i1, i2]
        } else if d02 >= d12 && d02 >= d01 {
            [i1, i0, i2]
        } else {
            [i2, i0, i1]
        };
        let finders = self.finders();
        let (a, b, c) = (&finders[tl].at, &finders[tr].at, &finders[bl].at);
        if (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0.0 {
            (tr, bl) = (bl, tr);
        }
        Triple { tl: finders[tl].at, tr: finders[tr].at, bl: finders[bl].at, inverted: finders[tl].inverted }
    }

    /// The next triple to retry, or `None` once all have been tried.
    pub fn next_triple(&mut self) -> Option<Triple> {
        if !self.sets_ready {
            self.sets_ready = true;
            self.schedule();
        }
        while self.set_cursor < self.set_count {
            let ids = self.sets[self.set_cursor].ids;
            self.set_cursor += 1;
            if !ids.iter().all(|id| self.pick.contains(id)) {
                return Some(self.triple(ids));
            }
        }
        None
    }

    /// Collect the most compact triples among near neighbors, in order.
    fn schedule(&mut self) {
        if self.count < 3 {
            return;
        }
        let filter = self.count > 5;
        for i in 0..self.count - 2 {
            let f0 = self.finders()[i];
            // The largest legal symbol, with an allowance for perspective.
            let reach = f0.at.ms * 177.0 * 1.5;
            let mut near = Best::NEW;
            for j in i + 1..self.count {
                let f1 = self.finders()[j];
                let (smallest, largest) = min_max([f0.at.ms, f1.at.ms, f1.at.ms]);
                if f1.inverted != f0.inverted || filter && largest > 2.4 * smallest + 2.0 / 7.0 {
                    continue;
                }
                let distance = self.dist2(i, j);
                if distance > reach * reach {
                    continue;
                }
                // A far finder with many hits can be the squeezed leg of a tilted code.
                near.keep(j, distance / f1.hits, 15);
            }
            for u in 0..near.count {
                let i1 = near.ids[u];
                let f1 = self.finders()[i1];
                let d01 = self.dist2(i, i1);
                for v in u + 1..near.count {
                    let i2 = near.ids[v];
                    let f2 = self.finders()[i2];
                    let (a, b, c) = sides(d01, self.dist2(i1, i2), self.dist2(i, i2));
                    if a == 0.0 || b == 0.0 || filter && (a > 4.0 * b || b > 4.0 * a) {
                        continue;
                    }
                    let (da, db) = (sqrt(a), sqrt(b));
                    let modules = (da + db) / (2.0 * ((f0.at.ms + f1.at.ms + f2.at.ms) / 3.0)) + 7.0;
                    if modules < 21.0 * 0.8 || modules > 177.0 * 1.5 {
                        continue;
                    }
                    // Finder legs span 60 to 120 degrees.
                    let cosine = (a + b - c) / (2.0 * sqrt(a * b));
                    if filter && cosine.abs() > 0.5 {
                        continue;
                    }
                    let hits = f0.hits + f1.hits + f2.hits;
                    self.keep_set(Set { score: (da + db + (da - db).abs()) / hits, ids: [i, i1, i2] });
                }
            }
        }
        for end in (1..self.set_count).rev() {
            self.sets.swap(0, end);
            self.sift_down(end);
        }
    }

    /// Add to the heap, which has the worst score on top and is replaced from there when full.
    fn keep_set(&mut self, set: Set) {
        let mut at = self.set_count;
        if at < SETS {
            self.set_count += 1;
            self.sets[at] = set;
            while at > 0 {
                let parent = (at - 1) / 2;
                if self.sets[parent].score >= self.sets[at].score {
                    break;
                }
                self.sets.swap(parent, at);
                at = parent;
            }
        } else if set.score < self.sets[0].score {
            self.sets[0] = set;
            self.sift_down(SETS);
        }
    }

    fn sift_down(&mut self, end: usize) {
        let mut at = 0;
        loop {
            let mut child = 2 * at + 1;
            if child >= end {
                return;
            }
            if child + 1 < end && self.sets[child + 1].score > self.sets[child].score {
                child += 1;
            }
            if self.sets[at].score >= self.sets[child].score {
                return;
            }
            self.sets.swap(at, child);
            at = child;
        }
    }
}

/// The finders with the lowest rank, up to a limit of 16, in the order they came. Equal ranks keep the
/// earlier one.
pub struct Best {
    pub ids: [usize; 16],
    ranks: [f64; 16],
    pub count: usize,
}

impl Best {
    pub const NEW: Self = Best { ids: [0; 16], ranks: [0.0; 16], count: 0 };

    pub fn keep(&mut self, id: usize, rank: f64, limit: usize) {
        let mut at = self.count;
        if at < limit {
            self.count += 1;
        } else {
            at = 0;
            for i in 1..limit {
                if self.ranks[at] < self.ranks[i] {
                    at = i;
                }
            }
            if rank >= self.ranks[at] {
                return;
            }
        }
        self.ids[at] = id;
        self.ranks[at] = rank;
    }
}

#[inline(never)]
pub fn min_max(v: [f64; 3]) -> (f64, f64) {
    let (mut lo, mut hi) = (v[0], v[0]);
    for v in v {
        if v < lo {
            lo = v;
        }
        if v > hi {
            hi = v;
        }
    }
    (lo, hi)
}

/// Squared sides of a triangle as (shortest, middle, longest).
pub fn sides(d01: f64, d12: f64, d02: f64) -> (f64, f64, f64) {
    let (a, c) = min_max([d01, d12, d02]);
    (a, d01 + d12 + d02 - a - c, c)
}

/// The module size of five runs that are close enough to 1:1:3:1:1: half a module off per outer run
/// and one and a half for the center.
fn ratio(runs: [i32; 5]) -> Option<f64> {
    let total: i32 = runs.iter().sum();
    let fits = |i: usize, lo: i32, hi: i32| lo * total < 14 * runs[i] && 14 * runs[i] < hi * total;
    (total >= 7 && fits(0, 1, 3) && fits(1, 1, 3) && fits(2, 3, 9) && fits(3, 1, 3) && fits(4, 1, 3))
        .then(|| total as f64 / 7.0)
}
