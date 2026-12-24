//! Scan lines for the linear barcode readers: pick rows, turn each into bar and space widths, and
//! accept a text only once separate rows agree on it.
//!
//! The including crate provides `crate::decode(runs, out)`, which looks for one symbol in a row of
//! widths and returns the length of its text, or 0.

use crate::pixels::{self, MAX_SIDE};
use core::ptr::addr_of_mut;

pub const MAX_TEXT: usize = 2048;
/// Rows tried per pass, from the middle outwards.
const LINES: usize = 64;
/// Texts remembered while waiting for a second row to confirm one of them.
const CANDIDATES: usize = 4;

struct Candidate {
    text: [u8; MAX_TEXT],
    len: usize,
    rows: [usize; 4],
    votes: usize,
}

struct State {
    line: [i32; MAX_SIDE],
    copy: [i32; MAX_SIDE],
    runs: [f32; MAX_SIDE + 2],
    text: [u8; MAX_TEXT],
    candidates: [Candidate; CANDIDATES],
}

const EMPTY: Candidate = Candidate { text: [0; MAX_TEXT], len: 0, rows: [0; 4], votes: 0 };
static mut STATE: State = State {
    line: [0; MAX_SIDE],
    copy: [0; MAX_SIDE],
    runs: [0.0; MAX_SIDE + 2],
    text: [0; MAX_TEXT],
    candidates: [EMPTY; CANDIDATES],
};

/// The readers need no memory besides the luma plane.
pub const fn scratch_size(_: usize, _: usize) -> usize {
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    // SAFETY: takes the address only.
    unsafe { addr_of_mut!(STATE.text) }.cast()
}

/// Peaks closer than this are always noise: 8 gray levels over three rows.
const MIN_DELTA: i32 = 24;
/// How to look at a row, clean rows first: the row's contrast divided by the first number is how far
/// apart neighboring light and dark peaks must be, the second is how often to smooth against noise,
/// and the third is the distance to sharpen over against blur (0 for not at all).
const PASSES: [(i32, usize, usize); 8] = [
    (4, 0, 0), (8, 0, 0), (4, 2, 0), (12, 1, 0),
    (6, 0, 1), (6, 0, 2), (6, 0, 3), (6, 1, 4),
];

/// Read the image. Returns the length of the text at `output()`, or 0.
pub fn read() -> usize {
    let Some((luma, width, height)) = pixels::image() else { return 0 };
    // SAFETY: wasm runs one call at a time and nothing else holds a reference to STATE.
    let state = unsafe { &mut *addr_of_mut!(STATE) };
    for candidate in &mut state.candidates {
        candidate.votes = 0;
    }
    let gap = (height / LINES).max(1);
    for pass in PASSES {
        for k in 0..LINES.min(height) {
            let offset = k.div_ceil(2) * gap;
            let y = if k % 2 == 1 { height / 2 + offset } else { (height / 2).wrapping_sub(offset) };
            if !state.row(luma, width, height, y, pass) {
                continue;
            }
            // The rows next to a hit are the likeliest to confirm it, however short the bars are.
            for near in [y + 3, y.wrapping_sub(3), y + 6, y.wrapping_sub(6), y + 1, y.wrapping_sub(1)] {
                if let Some(len) = state.agreed() {
                    return len;
                }
                state.row(luma, width, height, near, pass);
            }
            if let Some(len) = state.agreed() {
                return len;
            }
        }
    }
    0
}

impl State {
    /// Decode one row in both directions and count its vote. Returns whether it held a symbol.
    fn row(&mut self, luma: &[u8], width: usize, height: usize, y: usize, pass: (i32, usize, usize)) -> bool {
        if y >= height {
            return false;
        }
        let count = self.runs(luma, width, height, y, pass);
        for _ in 0..2 {
            let Some(runs) = self.runs.get_mut(..count) else { return false };
            let len = crate::decode(runs, &mut self.text);
            if len > 0 {
                self.vote(len, y);
                return true;
            }
            // Upside down: the same widths from the other end.
            runs.reverse();
        }
        false
    }

    fn vote(&mut self, len: usize, y: usize) {
        let Some(text) = self.text.get(..len) else { return };
        for candidate in &mut self.candidates {
            if candidate.votes == 0 {
                candidate.text[..len].copy_from_slice(text);
                candidate.len = len;
            } else if candidate.text.get(..candidate.len) != Some(text) {
                continue;
            }
            // One row is one vote, however many passes read it.
            if !candidate.rows.iter().take(candidate.votes).any(|&row| row == y) {
                if let Some(slot) = candidate.rows.get_mut(candidate.votes) {
                    *slot = y;
                    candidate.votes += 1;
                }
            }
            return;
        }
    }

    /// The text two rows agree on, with two more votes than any other. It is copied to `text`.
    fn agreed(&mut self) -> Option<usize> {
        let best = (0..CANDIDATES).max_by_key(|&i| self.candidates[i].votes)?;
        let rival = (0..CANDIDATES).filter(|&i| i != best).map(|i| self.candidates[i].votes).max()?;
        let winner = self.candidates.get(best)?;
        if winner.votes < rival + 2 {
            return None;
        }
        self.text = winner.text;
        Some(winner.len)
    }

    /// Fill `runs` with the widths along row `y`, in pixels with fractions. Even entries are light
    /// and odd ones dark; the first and last are light. Returns how many there are.
    fn runs(&mut self, luma: &[u8], width: usize, height: usize, y: usize, pass: (i32, usize, usize)) -> usize {
        let (contrast, smooth, reach) = pass;
        // Three rows together hold less noise than one, and a slightly tilted bar barely moves.
        let rows = [y.saturating_sub(1), y, (y + 1).min(height - 1)];
        let line = &mut self.line[..width];
        line.fill(0);
        for row in rows {
            for (sum, &v) in line.iter_mut().zip(&luma[row * width..]) {
                *sum += v as i32;
            }
        }
        if spread(line) < MIN_DELTA {
            return 0;
        }
        for _ in 0..smooth {
            let copy = &mut self.copy[..width];
            copy.copy_from_slice(line);
            for (out, w) in line.iter_mut().skip(1).zip(copy.windows(3)) {
                *out = (w[0] + 2 * w[1] + w[2] + 2) / 4;
            }
        }
        if reach > 0 {
            // Undo part of a blur: push every pixel away from its neighbors at this distance.
            let copy = &mut self.copy[..width];
            copy.copy_from_slice(line);
            for (out, w) in line.iter_mut().skip(reach).zip(copy.windows(2 * reach + 1)) {
                *out = 3 * w[reach] - w[0] - w[2 * reach];
            }
        }
        let delta = (spread(line) / contrast).max(MIN_DELTA);

        // Walk between alternating light and dark peaks. An edge sits where the row crosses the
        // middle between the two peaks around it, so slow changes in light do not move it.
        let mut count = 0;
        let mut last_edge = 0.0;
        let mut light = true;
        let (mut peak_at, mut peak) = (0, line[0]);
        let mut before = peak; // the previous peak
        let mut close = |at: usize, value: i32, before: i32, line: &[i32]| {
            // Twice the middle, to stay in integers.
            let middle = value + before;
            let mut x = at;
            while x > 0 && (2 * line[x - 1] > middle) == (2 * value > middle) {
                x -= 1;
            }
            let edge = if x == 0 { 0.0 } else {
                let (a, b) = (2 * line[x - 1], 2 * line[x]);
                // Pixel centers are at + 0.5; a and b lie on different sides of the middle.
                x as f32 - 0.5 + (middle - a) as f32 / (b - a) as f32
            };
            if let Some(run) = self.runs.get_mut(count) {
                *run = edge - last_edge;
                count += 1;
            }
            last_edge = edge;
        };
        let mut first = true;
        for (x, &v) in line.iter().enumerate() {
            if (v > peak) == light && v != peak {
                (peak, peak_at) = (v, x);
            } else if (v - peak).abs() >= delta {
                if !first {
                    close(peak_at, peak, before, line);
                }
                first = false;
                before = peak;
                (peak, peak_at) = (v, x);
                light = !light;
            }
        }
        if !first {
            close(peak_at, peak, before, line);
        }
        // The rest of the row, and an empty light run if it ended on a dark one.
        for run in [width as f32 - last_edge, 0.0] {
            if let Some(slot) = self.runs.get_mut(count) {
                *slot = run;
                count += 1;
            }
            if count % 2 == 1 {
                break;
            }
        }
        count
    }
}

/// Difference between the lightest and the darkest value.
fn spread(line: &[i32]) -> i32 {
    let (mut low, mut high) = (i32::MAX, i32::MIN);
    for &v in line {
        low = low.min(v);
        high = high.max(v);
    }
    high - low
}

/// Squared distance between measured widths and a pattern given in modules.
pub fn distance(widths: &[f32], pattern: impl Iterator<Item = u32>) -> f32 {
    widths.iter().zip(pattern).map(|(w, p)| (w - p as f32) * (w - p as f32)).sum()
}
