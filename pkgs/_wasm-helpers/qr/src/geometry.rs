/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen). Contains code derived from ZXing (Apache-2.0).
 */
//! Quads, homographies and size arithmetic.

use crate::math::{hypot, round};

/// A finder pattern: its center and module size in pixels.
#[derive(Clone, Copy)]
pub struct Pattern {
    pub x: f64,
    pub y: f64,
    pub ms: f64,
}

pub fn distance(a: &Pattern, b: &Pattern) -> f64 {
    hypot(b.x - a.x, b.y - a.y)
}

/// A 3x3 projective transform, row-major, applied to `[x, y, 1]` with a perspective divide.
pub type Map = [f64; 9];
/// Four corners as interleaved x and y, clockwise from the top left.
pub type Quad = [f64; 8];

pub fn map_point(m: &Map, x: f64, y: f64) -> (f64, f64) {
    let den = m[6] * x + m[7] * y + m[8];
    ((m[0] * x + m[1] * y + m[2]) / den, (m[3] * x + m[4] * y + m[5]) / den)
}

pub fn square_to_quad(&[x1, y1, x2, y2, x3, y3, x4, y4]: &Quad) -> Map {
    let dx3 = x1 - x2 + x3 - x4;
    let dy3 = y1 - y2 + y3 - y4;
    let (mut a31, mut a32) = (0.0, 0.0);
    let (mut x, mut y) = (x3 - x2, y3 - y2);
    if dx3 != 0.0 || dy3 != 0.0 {
        let dx1 = x2 - x3;
        let dx2 = x4 - x3;
        let dy1 = y2 - y3;
        let dy2 = y4 - y3;
        let den = dx1 * dy2 - dx2 * dy1;
        a31 = (dx3 * dy2 - dx2 * dy3) / den;
        a32 = (dx1 * dy3 - dx3 * dy1) / den;
        x = x4 - x1 + a32 * x4;
        y = y4 - y1 + a32 * y4;
    }
    [x2 - x1 + a31 * x2, x, x1, y2 - y1 + a31 * y2, y, y1, a31, a32, 1.0]
}

/// The map that takes the quad `from` to the quad `to`, and the square-to-`from` map, which the
/// scanner needs (see `Scanner::fine`).
pub fn quad_to_quad(from: &Quad, to: &Quad) -> (Map, Map) {
    let a = square_to_quad(to);
    let m = square_to_quad(from);
    let mut adjugate = [0.0; 9];
    let mut out = [0.0; 9];
    for i in 0..9 {
        let (r, c) = (i / 3, i % 3);
        let (r1, r2) = ((c + 1) % 3 * 3, (c + 2) % 3 * 3);
        let (c1, c2) = ((r + 1) % 3, (r + 2) % 3);
        adjugate[i] = m[r1 + c1] * m[r2 + c2] - m[r1 + c2] * m[r2 + c1];
    }
    for i in 0..9 {
        let (r, c) = (i / 3 * 3, i % 3);
        out[i] = a[r] * adjugate[c] + a[r + 1] * adjugate[c + 3] + a[r + 2] * adjugate[c + 6];
    }
    (out, m)
}

/// The legal QR size nearest to an estimate. Nonsense for estimates far out of range, which the
/// caller rejects by comparing the two.
pub fn snap_size(estimate: f64) -> i32 {
    round((estimate - 17.0) / 4.0).wrapping_mul(4) + 17
}
