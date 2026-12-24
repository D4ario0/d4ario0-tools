
//! The search: pick finder triples per layer, sample the modules through a homography, and read
//! the symbol.

use crate::detect::{self, Best, LAYERS, Layer, Plane, Triple, ceil_div, min_max, sides};
use crate::geometry::{Map, distance, map_point, quad_to_quad, snap_size, square_to_quad};
use crate::math::{cbrt, ceil, round};
use crate::pixels;
use crate::symbol::Symbol;

/// Nothing left to try.
const DONE: i32 = -1;
/// An attempt failed; there may be more.
const MISSED: i32 = -2;

pub struct Scanner {
    pub symbol: Symbol,
    layers: [Layer; LAYERS],
    /// Layers in use; 0 before `start` and after the search is over.
    count: usize,
    /// The layer the next retry starts with.
    next: usize,
    /// The map from modules to pixels of the layer.
    map: Map,
    /// The same for the native pixels, until `quad_to_quad` replaces it.
    ///
    /// The TypeScript uses one array for both, so after the tiles of a large symbol fail, its last
    /// attempt reads through the leftovers of the last tile. `map` and `fine` keep that behavior.
    fine: Map,
    inverted: bool,
}

/// The center of a module, or of the 5x5 alignment pattern nearest to the bottom right corner.
type Point = (f64, f64);

impl Scanner {
    pub const NEW: Scanner = Scanner {
        symbol: Symbol::NEW,
        layers: [Layer::EMPTY; LAYERS],
        count: 0,
        next: 0,
        map: [0.0; 9],
        fine: [0.0; 9],
        inverted: false,
    };

    /// Threshold every layer, smallest first, and try its best triple.
    pub fn start(&mut self) -> i32 {
        self.count = 0;
        let Some((luma, width, height)) = pixels::image() else { return DONE };
        // Thresholds need five rows of 8x8 blocks, and no code fits in less than 21 pixels anyway.
        if width < 8 || height < 33 {
            return DONE;
        }
        let count = detect::build(&mut self.layers, luma, width, height);
        for i in (0..count).rev() {
            self.layers[i].binarize();
            if !self.layers[i].find() {
                return DONE;
            }
            if let Some(ids) = pick(&self.layers[i..count]) {
                self.layers[i].pick = ids;
                let triple = self.layers[i].triple(ids);
                if let Some(length) = self.attempt(i, triple) {
                    return length;
                }
            }
        }
        self.count = count;
        self.next = count - 1;
        MISSED
    }

    /// Try the next triple, taking the layers in turn.
    pub fn retry(&mut self) -> i32 {
        for _ in 0..self.count {
            let i = self.next;
            self.next = if i == 0 { self.count - 1 } else { i - 1 };
            if let Some(triple) = self.layers[i].next_triple() {
                return self.attempt(i, triple).unwrap_or(MISSED);
            }
        }
        DONE
    }

    /// Read the symbol at a triple. Returns the length of its text.
    fn attempt(&mut self, i: usize, mut t: Triple) -> Option<i32> {
        let layer = &self.layers[i];
        let tilted = (t.tr.y - t.tl.y).abs() > (t.tr.x - t.tl.x).abs();
        let mut pitch = if tilted { layer.edge_pitch(&t.tl, &t.tr, t.inverted) } else { 0.0 };
        // Large blurred symbols get a template fit first; the others are refined if they fail.
        let fit = pitch != 0.0 && distance(&t.tl, &t.tr) / pitch + 7.0 >= 45.0;
        if fit {
            for at in [&mut t.tl, &mut t.tr, &mut t.bl] {
                layer.fit(at, t.inverted);
            }
            layer.refine_triple(&mut t);
            pitch = layer.edge_pitch(&t.tl, &t.tr, t.inverted);
        }
        self.inverted = t.inverted;
        if let Some(length) = self.project(i, &t, pitch) {
            return Some(length);
        }
        if fit || !self.layers[i].refine_triple(&mut t) {
            return None;
        }
        self.project(i, &t, pitch)
    }

    /// Whether the module at (x, y) is dark, or light in an inverted symbol. 0 outside the image.
    fn read(&self, s: &Plane, map: &Map, x: f64, y: f64) -> u8 {
        let (x, y) = map_point(map, x, y);
        let (w, h) = (s.w as f64, s.h as f64);
        if x >= 0.0 && y >= 0.0 && x < w && y < h {
            let (x, y) = (x as usize, y as usize);
            let dark = s.luma[y * s.w + x] <= s.cuts[(y >> s.sh) * s.bw + (x >> s.sh)];
            (dark != self.inverted) as u8
        } else if x < 0.0 || y < 0.0 || x >= w || y >= h {
            0
        } else {
            // NaN from a degenerate map counts as light.
            self.inverted as u8
        }
    }

    /// Estimate the fourth corner from the pitch at the other three, and map the unit square there.
    fn perspective(&mut self, t: &Triple, p0: f64, p1: f64, p2: f64) -> bool {
        let Triple { tl, tr, bl, .. } = t;
        // Pitch changes with the 3/2 power of the perspective divisor.
        let wx = cbrt(p0 / p1);
        let wx = wx * wx;
        let wy = cbrt(p0 / p2);
        let wy = wy * wy;
        let den = wx + wy - 1.0;
        if den == 0.0 {
            return false;
        }
        let x = (wx * tr.x + wy * bl.x - tl.x) / den;
        let y = (wx * tr.y + wy * bl.y - tl.y) / den;
        let dx3 = tl.x - tr.x + x - bl.x;
        let dy3 = tl.y - tr.y + y - bl.y;
        if (dx3 != 0.0 || dy3 != 0.0) && (tr.x - x) * (bl.y - y) - (bl.x - x) * (tr.y - y) == 0.0 {
            return false;
        }
        self.map = square_to_quad(&[tl.x, tl.y, tr.x, tr.y, x, y, bl.x, bl.y]);
        true
    }

    /// Fit the 5x5 alignment template at 7x7 offsets, in steps of `step`, around a center. Positions
    /// are in units of `side`, from `origin`. `nearest` breaks ties toward the smallest offset.
    #[allow(clippy::too_many_arguments)]
    fn search_align(
        &self, s: &Plane, map: &Map, origin: f64, side: f64, bx: f64, by: f64, step: f64, nearest: bool,
    ) -> Option<Point> {
        let (mut best_x, mut best_y) = (0.0, 0.0);
        let mut best = if nearest { 99 } else { 6 };
        for sy in -3..=3 {
            for sx in -3..=3 {
                let dx = sx as f64 * step;
                let dy = sy as f64 * step;
                let cap = best + nearest as i32;
                let mut errors = 0;
                'template: for y in -2i32..=2 {
                    for x in -2i32..=2 {
                        let u = origin + (bx + dx + x as f64) / side;
                        let v = origin + (by + dy + y as f64) / side;
                        let expected = x.abs() == 2 || y.abs() == 2 || x == 0 && y == 0;
                        if (self.read(s, map, u, v) == 1) != expected {
                            errors += 1;
                            if errors >= cap {
                                break 'template;
                            }
                        }
                    }
                }
                if errors > best
                    || errors == best && (!nearest || dx * dx + dy * dy >= best_x * best_x + best_y * best_y)
                {
                    continue;
                }
                (best_x, best_y, best) = (dx, dy, errors);
            }
        }
        (best <= 5).then(|| map_point(map, origin + (bx + best_x) / side, origin + (by + best_y) / side))
    }

    /// Whether the two timing tracks alternate. Most wrong triples and sizes end here.
    fn timing(&self, s: &Plane, map: &Map, size: usize) -> bool {
        let total = size as i32 - 16;
        let (mut across, mut down) = (0, 0);
        for i in 8..size - 8 {
            let c = i as f64 + 0.5;
            let expected = 1 - (i & 1) as u8;
            across += (self.read(s, map, c, 6.5) == expected) as i32;
            down += (self.read(s, map, 6.5, c) == expected) as i32;
            let n = i as i32 - 7;
            if 100 * (across + down + 2 * (total - n)) < 150 * total && across != n && down != n {
                return false;
            }
        }
        100 * (across + down) >= 150 * total || across == total || down == total
    }

    /// Sample the modules of a rectangle.
    fn sample(&mut self, s: &Plane, map: &Map, size: usize, [left, right, top, bottom]: [usize; 4]) {
        for y in top..bottom {
            for x in left..right {
                self.symbol.grid[y * size + x] = self.read(s, map, x as f64 + 0.5, y as f64 + 0.5);
            }
        }
    }

    fn read_symbol(&mut self, s: &Plane, map: Map, size: usize) -> Option<i32> {
        if !self.timing(s, &map, size) {
            return None;
        }
        self.sample(s, &map, size, [0, size, 0, size]);
        self.symbol.decode(size)
    }

    /// Check the timing tracks and the version number of a version 7 or later.
    fn confirm(&mut self, s: &Plane, map: Map, size: usize) -> bool {
        self.timing(s, &map, size) && {
            self.sample(s, &map, size, [size - 11, size - 8, 0, 6]);
            self.sample(s, &map, size, [0, 6, size - 11, size - 8]);
            self.symbol.version_fits(size)
        }
    }

    /// Try the likely sizes of the symbol at a triple. `pitch` is the module size, or 0 if unknown.
    fn project(&mut self, i: usize, t: &Triple, pitch: f64) -> Option<i32> {
        let Triple { tl, tr, bl, .. } = *t;
        let sum = tl.ms + tr.ms + bl.ms;
        let ms = sum / 3.0;
        let (min, max) = min_max([tl.ms, tr.ms, bl.ms]);
        let (ax, ay, bx, by) = (tr.x - tl.x, tr.y - tl.y, bl.x - tl.x, bl.y - tl.y);
        let area = (ax * by - ay * bx).abs();
        let span = if ay.abs() > by.abs() { ay.abs() } else { by.abs() };
        let modules = |ms: f64| if span > 0.0 && ms > 0.0 { area / (span * ms) + 7.0 } else { f64::INFINITY };
        let length = distance(&tl, &tr);
        // Tilt changes the pitch from finder to finder. If it does, the two on the edge decide.
        let estimate = if pitch != 0.0 {
            length / pitch + 7.0
        } else if max > (10.0 / 9.0) * min {
            length * 2.0 / (tl.ms + tr.ms) + 7.0
        } else {
            modules(sum - min - max)
        };
        let mean_estimate = modules(ms);
        let snapped = snap_size(estimate);
        let mean = snap_size(mean_estimate);
        let sizes = [snapped, mean, snapped.wrapping_sub(4), snapped.wrapping_add(4)];
        for (k, size) in sizes.into_iter().enumerate() {
            if k > 0 && size == snapped || k > 1 && size == mean || !(21..=177).contains(&size) {
                continue;
            }
            if (size as f64 - if k == 1 { mean_estimate } else { estimate }).abs() > 6.0 {
                continue;
            }
            // Where the bottom right alignment pattern is if there is no perspective.
            let f = 1.0 - 3.0 / (size - 7) as f64;
            let corner = (tl.x + (tr.x - tl.x + bl.x - tl.x) * f, tl.y + (tr.y - tl.y + bl.y - tl.y) * f);
            let size = size as usize;
            // Data can look like an alignment pattern, so the estimate gets its turn too.
            if let Some(found) = self.align(i, t, size, corner, ms) {
                if let Some(length) = self.project_to(i, t, size, found) {
                    return Some(length);
                }
            }
            if let Some(length) = self.project_to(i, t, size, corner) {
                return Some(length);
            }
        }
        None
    }

    /// Find the bottom right alignment pattern.
    fn align(&mut self, i: usize, t: &Triple, size: usize, (ex, ey): Point, ms: f64) -> Option<Point> {
        if size < 25 {
            return None;
        }
        let Triple { tl, tr, bl, .. } = t;
        if !self.inverted && self.perspective(t, tl.ms, tr.ms, bl.ms) {
            let ax = tr.x + bl.x - 2.0 * tl.x;
            let ay = tr.y + bl.y - 2.0 * tl.y;
            let scale = (ax * (ex - tl.x) + ay * (ey - tl.y)) / (ax * ax + ay * ay);
            let m = &self.map;
            let den = (m[6] + m[7]) * scale + m[8];
            let dx = ((m[0] + m[1]) * scale + m[2]) / den - ex;
            let dy = ((m[3] + m[4]) * scale + m[5]) / den - ey;
            // Within three modules the difference is measurement noise.
            if !(dx * dx + dy * dy <= 9.0 * ms * ms) {
                let layer = &self.layers[i];
                let plane = layer.plane;
                let [p0, p1, p2] = [tl, tr, bl].map(|at| layer.finder_pitch(at));
                if p0 == 0.0 || p1 == 0.0 || p2 == 0.0 || !self.perspective(t, p0, p1, p2) {
                    return None;
                }
                let side = 3.0 / (1.0 - scale);
                return self.search_align(&plane, &self.map, scale, side, 0.0, 0.0, 1.0, false);
            }
        }
        self.find_align(i, ex, ey, ms)
    }

    /// Search around the expected center for a dark run of about one module in both directions.
    fn find_align(&self, i: usize, ex: f64, ey: f64, ms: f64) -> Option<Point> {
        let layer = &self.layers[i];
        let reach = round(5.0 * ms).max(8) as f64;
        let from = |e: f64| round(e - reach).max(1);
        let to = |e: f64, side: usize| round(e + reach).min(side as i32 - 2);
        let (x_lo, x_hi) = (from(ex), to(ex, layer.plane.w));
        let (y_lo, y_hi) = (from(ey), to(ey, layer.plane.h));
        let dark = !self.inverted;
        let fits = |n: i32| !((n as f64) < 0.4 * ms || n as f64 > 2.5 * ms);
        let cap = ceil(3.0 * ms) as i32 - 1;
        let mut best = f64::INFINITY;
        let mut found = None;
        for y in y_lo..=y_hi {
            // A run that began before the window does not count.
            let mut x = x_lo - 1;
            x += layer.run(x, y, 1, 0, dark, x_hi + 1 - x);
            x = x.max(x_lo);
            while x <= x_hi {
                x += layer.run(x, y, 1, 0, !dark, x_hi + 1 - x);
                if x > x_hi {
                    break;
                }
                let w = layer.run(x, y, 1, 0, dark, x_hi + 1 - x);
                let cx = x as f64 + w as f64 / 2.0;
                let column = x + (w + 1) / 2;
                x += w + 1;
                if !fits(w) {
                    continue;
                }
                let up = layer.run(column, y - 1, 0, -1, dark, cap);
                let h = up + layer.run(column, y + 1, 0, 1, dark, cap) + 1;
                if !fits(h) {
                    continue;
                }
                let cy = (y - up) as f64 + h as f64 / 2.0;
                let distance = (cx - ex) * (cx - ex) + (cy - ey) * (cy - ey);
                if distance < best {
                    best = distance;
                    found = Some((cx, cy));
                }
            }
        }
        found
    }

    /// Read a symbol of a known size with its bottom right alignment pattern at (x, y).
    fn project_to(&mut self, i: usize, t: &Triple, size: usize, (x, y): Point) -> Option<i32> {
        let far = size as f64 - 3.5;
        let inset = size as f64 - 6.5;
        let from = [3.5, 3.5, far, 3.5, inset, inset, 3.5, far];
        let Triple { tl, tr, bl, .. } = t;
        (self.map, self.fine) = quad_to_quad(&from, &[tl.x, tl.y, tr.x, tr.y, x, y, bl.x, bl.y]);
        let plane = self.layers[i].plane;
        // Smaller layers can also be read from the native pixels, with their own thresholds.
        let mut native = plane;
        if i > 0 {
            let scale = (1 << i) as f64;
            let offset = (scale - 1.0) / 2.0;
            self.fine = self.map;
            for k in 0..6 {
                self.fine[k] = scale * self.map[k] + offset * self.map[6 + k % 3];
            }
            let full = &self.layers[0].plane;
            native.sh += i;
            native.luma = full.luma;
            native.w = full.w.min(plane.bw << native.sh);
            native.h = full.h.min(ceil_div(plane.h, 8) << native.sh);
        }
        let best = |s: &Self| if i > 0 { s.fine } else { s.map };
        if size < 45 {
            if let Some(length) = self.read_symbol(&plane, self.map, size) {
                return Some(length);
            }
            if i == 0 {
                return None;
            }
            return self.read_symbol(&native, self.fine, size);
        }
        // The version number is checked before the slow search for every alignment pattern.
        if !self.confirm(&native, best(self), size) && (i == 0 || !self.confirm(&plane, self.map, size)) {
            return None;
        }
        if self.sample_tiles(&native, best(self), size) {
            if let Some(length) = self.symbol.decode(size) {
                return Some(length);
            }
        }
        if let Some(length) = self.read_symbol(&native, best(self), size) {
            return Some(length);
        }
        if i == 0 {
            return None;
        }
        self.read_symbol(&plane, self.map, size)
    }

    /// Sample a large symbol tile by tile between its alignment patterns. Returns false if none was
    /// found.
    fn sample_tiles(&mut self, s: &Plane, map: Map, size: usize) -> bool {
        let (positions, count) = crate::symbol::alignments(size);
        let positions = &positions[..count];
        let last = size - 7;
        let mut nodes = [[(0.0, 0.0); 7]; 7];
        let mut located = false;
        for (row, &y) in nodes.iter_mut().zip(positions) {
            for (node, &x) in row.iter_mut().zip(positions) {
                let finder = x == 6 && (y == 6 || y == last) || x == last && y == 6;
                let (cx, cy) = (x as f64, y as f64);
                let found = if finder { None } else { self.search_align(s, &map, 0.5, 1.0, cx, cy, 0.5, true) };
                located |= found.is_some();
                *node = found.unwrap_or_else(|| map_point(&map, cx + 0.5, cy + 0.5));
            }
        }
        if !located {
            return false;
        }
        for (yi, ys) in positions.windows(2).enumerate() {
            for (xi, xs) in positions.windows(2).enumerate() {
                let (left, right, top, bottom) = (xs[0], xs[1], ys[0], ys[1]);
                let [l, r, t, b] = [left, right, top, bottom].map(|v| v as f64 + 0.5);
                let [p0, p1, p2, p3] = [nodes[yi][xi], nodes[yi][xi + 1], nodes[yi + 1][xi + 1], nodes[yi + 1][xi]];
                let (tile, square) =
                    quad_to_quad(&[l, t, r, t, r, b, l, b], &[p0.0, p0.1, p1.0, p1.1, p2.0, p2.1, p3.0, p3.1]);
                (self.map, self.fine) = (tile, square);
                self.sample(s, &tile, size, [
                    if xi == 0 { 0 } else { left },
                    if xi + 2 == count { size } else { right },
                    if yi == 0 { 0 } else { top },
                    if yi + 2 == count { size } else { bottom },
                ]);
            }
        }
        true
    }
}

/// The triple of the first layer that looks most like a symbol, for the mandatory attempt. The
/// other layers are the smaller ones, already searched. Both polarities compete.
fn pick(layers: &[Layer]) -> Option<[usize; 3]> {
    let finders = layers[0].finders();
    let hits = |ids: [usize; 3]| finders[ids[0]].hits + finders[ids[1]].hits + finders[ids[2]].hits;
    match (pick_polarity(layers, false), pick_polarity(layers, true)) {
        // Geometry alone favors well-formed false triples; the hits keep weak true ones in play.
        (Some((dark, a)), Some((light, b))) => {
            Some(if (b + 0.1) * hits(dark) < (a + 0.1) * hits(light) { light } else { dark })
        }
        (dark, light) => dark.or(light).map(|(ids, _)| ids),
    }
}

/// The best triple of one polarity and how far it is from a right isosceles triangle.
fn pick_polarity(layers: &[Layer], inverted: bool) -> Option<([usize; 3], f64)> {
    let layer = &layers[0];
    let finders = layer.finders();
    // With three confirmed finders, ignore those that a single row hit.
    let confirmed = finders.iter().filter(|f| f.inverted == inverted && f.hits >= 2.0).count();
    let minimum = if confirmed >= 3 { 2.0 } else { 1.0 };
    let mut best = Best::NEW;
    for (i, f) in finders.iter().enumerate() {
        if f.inverted == inverted && f.hits >= minimum {
            best.keep(i, -f.hits, 16);
        }
    }
    let count = best.count;
    if count < 3 {
        return None;
    }
    let ids = &best.ids[..count];
    // Whether one smaller layer has a finder of its own, near and of a similar size, for each of
    // three. This saves triples whose module sizes differ because of perspective.
    let confirmed = |ids: [usize; 3]| {
        layers.iter().enumerate().skip(1).any(|(up, upper)| {
            let scale = (1 << up) as f64;
            let offset = (scale - 1.0) / 2.0;
            let mut taken = [usize::MAX; 3];
            for role in 0..3 {
                let at = &finders[ids[role]].at;
                let mut nearest = f64::INFINITY;
                for (i, f) in upper.finders().iter().enumerate() {
                    let ms = scale * f.at.ms;
                    let (smallest, largest) = min_max([at.ms, ms, ms]);
                    let dx = scale * f.at.x + offset - at.x;
                    let dy = scale * f.at.y + offset - at.y;
                    let distance = dx * dx + dy * dy;
                    if f.inverted == inverted && largest <= 2.0 * smallest && distance < 4.0 * (largest * largest)
                        && distance < nearest && !taken[..role].contains(&i)
                    {
                        nearest = distance;
                        taken[role] = i;
                    }
                }
                if nearest == f64::INFINITY {
                    return false;
                }
            }
            true
        })
    };

    #[derive(Clone, Copy)]
    struct Choice {
        ids: [usize; 3],
        score: f64,
        hits: f64,
        relative: f64,
    }
    const NONE: Choice = Choice { ids: [0; 3], score: f64::INFINITY, hits: 0.0, relative: f64::INFINITY };
    let ratio = if count == 3 { 1.8 } else { 1.4 };
    // `plain` has the best raw geometry, which keeps finders of neighboring symbols apart; `ranked`
    // the best geometry relative to its size, with a bonus for hits.
    let (mut plain, mut ranked) = (NONE, NONE);
    for i in 0..count - 2 {
        for j in i + 1..count - 1 {
            for k in j + 1..count {
                let ids = [ids[i], ids[j], ids[k]];
                let [f0, f1, f2] = ids.map(|id| finders[id]);
                let (min, max) = min_max([f0.at.ms, f1.at.ms, f2.at.ms]);
                let weakest = min_max([f0.hits, f1.hits, f2.hits]).0;
                if max > ratio * min && (count != 8 || weakest < 4.0) && !confirmed(ids) {
                    continue;
                }
                let (a, b, c) = sides(layer.dist2(ids[0], ids[1]), layer.dist2(ids[1], ids[2]), layer.dist2(ids[0], ids[2]));
                let geometry = (c - 2.0 * b).abs() + (c - 2.0 * a).abs();
                let hits = f0.hits + f1.hits + f2.hits;
                let relative = geometry / c;
                if geometry < plain.score {
                    plain = Choice { ids, score: geometry, hits, relative };
                }
                let score = relative - 0.01 * hits;
                if score < ranked.score {
                    ranked = Choice { ids, score, hits, relative };
                }
            }
        }
    }
    if plain.score == f64::INFINITY {
        return None;
    }
    // Few finders are one symbol; `ranked` settles the ambiguous cases.
    let use_ranked = if count <= 7 {
        (0.08..=0.12).contains(&plain.relative)
    } else {
        count == 8 && ranked.hits >= 2.0 * plain.hits && ranked.hits <= 4.0 * plain.hits
    };
    let choice = if use_ranked { ranked } else { plain };
    Some((choice.ids, choice.relative))
}

