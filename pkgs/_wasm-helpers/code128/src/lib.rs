//! Reader for Code 128 (ISO/IEC 15417), for @d4ario0/barcode.
//!
//! A symbol counts only if its start, stop, quiet zones, every character and the check character
//! fit, and two rows of the image agree (`shared/linear.rs`). Symbols with FNC2, FNC3 or FNC4
//! (message append, reader programming, characters above 127) are not reported.

#![no_std]

#[path = "../../shared/linear.rs"]
mod linear;
#[path = "../../shared/pixels.rs"]
mod pixels;

use linear::distance;
pub use linear::scratch_size;

/// Element widths of symbol values 0 to 105 and of the stop, whose seventh element is left out.
/// Two bits each minus one, first element highest.
#[rustfmt::skip]
const SYMBOLS: [u16; 107] = [
    0x455, 0x545, 0x554, 0x116, 0x125, 0x215, 0x152, 0x161, 0x251, 0x512, 0x521, 0x611,
    0x059, 0x149, 0x158, 0x095, 0x185, 0x194, 0x590, 0x509, 0x518, 0x491, 0x581, 0x848,
    0x815, 0x905, 0x914, 0x851, 0x941, 0x950, 0x446, 0x464, 0x644, 0x026, 0x206, 0x224,
    0x062, 0x242, 0x260, 0x422, 0x602, 0x620, 0x04a, 0x068, 0x248, 0x086, 0x0a4, 0x284,
    0x884, 0x428, 0x608, 0x482, 0x4a0, 0x488, 0x806, 0x824, 0xa04, 0x842, 0x860, 0xa40,
    0x8c0, 0x530, 0xe00, 0x017, 0x035, 0x107, 0x134, 0x305, 0x314, 0x053, 0x071, 0x143,
    0x170, 0x341, 0x350, 0x710, 0x503, 0xc80, 0x701, 0x2c0, 0x01d, 0x10d, 0x11c, 0x0d1,
    0x1c1, 0x1d0, 0xc11, 0xd01, 0xd10, 0x44c, 0x4c4, 0xc44, 0x00e, 0x02c, 0x20c, 0x0c2,
    0x0e0, 0xc02, 0xc20, 0x08c, 0x0c8, 0x80c, 0xc08, 0x431, 0x413, 0x419, 0x680,
];
const SHIFT: u32 = 98;
const FNC1: u32 = 102;
const START_A: u32 = 103;
const START_C: u32 = 105;
const STOP: u32 = 106;
/// Narrowest light margin accepted on either side, in modules. The standard asks for 10.
const QUIET: f32 = 5.0;
/// Largest squared distance, in modules, between a character and its pattern.
const FIT: f32 = 0.6;
/// How much farther the second best pattern must be.
const MARGIN: f32 = 0.35;

fn element(symbol: u32, i: u32) -> u32 {
    (SYMBOLS.get(symbol as usize).map_or(0, |&s| s as u32) >> (10 - 2 * i) & 3) + 1
}

/// Look for a symbol. Returns the length of the ASCII text at `output()`, or 0.
#[unsafe(no_mangle)]
pub extern "C" fn read() -> usize {
    linear::read()
}

/// Find a symbol in a row of widths and write its text. Returns the length, or 0.
fn decode(runs: &[f32], out: &mut [u8]) -> usize {
    let mut at = 0;
    while let Some(rest) = runs.get(at..) {
        if rest.len() < 8 {
            break;
        }
        if let Some(len) = symbol(rest, out) {
            return len;
        }
        at += 2;
    }
    0
}

/// Six elements with `growth` taken off the bars and added to the spaces, and their sum.
fn character(runs: &[f32], growth: f32) -> Option<([f32; 6], f32)> {
    let mut widths = [0.0; 6];
    let mut sum = 0.0;
    for (i, (out, &run)) in widths.iter_mut().zip(runs.get(..6)?).enumerate() {
        *out = run + if i % 2 == 0 { -growth } else { growth };
        sum += *out;
    }
    Some((widths, sum))
}

/// Read a symbol whose left quiet zone is `runs[0]`.
fn symbol(runs: &[f32], out: &mut [u8]) -> Option<usize> {
    let (quiet, mut rest) = runs.split_first()?;
    let (_, sum) = character(rest, 0.0)?;
    let mut module = sum / 11.0;
    if *quiet < QUIET * module {
        return None;
    }
    // The start character shows how much wider than the spaces the bars came out (ink spread, blur,
    // exposure): its bars should add up to 4 modules in sets A and B, and 6 in set C.
    let bars = rest[0] + rest[2] + rest[4];
    let growth = (bars / module - if bars < 5.0 * module { 4.0 } else { 6.0 }) * module / 3.0;

    let mut set = 0;
    let mut other = 0; // the set of the next character only, after a shift
    let mut shifted = false;
    let mut weighted = 0;
    let mut previous = 0;
    let mut len = 0;
    for position in 0.. {
        let (widths, sum) = character(rest, growth)?;
        if !(0.75..1.33).contains(&(sum / (11.0 * module))) {
            return None;
        }
        module = sum / 11.0;
        let value = closest(widths.map(|w| w / module), position == 0)?;
        rest = rest.get(6..)?;

        if value == STOP {
            // `previous` was the check character: take it out of the sum and compare.
            let bar = (rest.first()? - growth) / module;
            let checked = position >= 3 && (weighted - previous * (position - 1)) % 103 == previous;
            let quiet = *rest.get(1)? >= QUIET * module;
            return (checked && quiet && (1.4..2.6).contains(&bar) && len > 0).then_some(len);
        }
        weighted += value * position.max(1);

        // The character before belongs to the text, now that this one is not the stop.
        if position >= 2 {
            let current = if shifted { other } else { set };
            let was_shifted = shifted;
            shifted = false;
            let mut write = |byte: u32| {
                *out.get_mut(len)? = byte as u8;
                len += 1;
                Some(())
            };
            match (current, previous) {
                // As first character FNC1 marks GS1 data; later it separates fields and reads as GS.
                (_, FNC1) => {
                    if position > 2 {
                        write(0x1d)?;
                    }
                }
                (2, 0..=99) => {
                    write(b'0' as u32 + previous / 10)?;
                    write(b'0' as u32 + previous % 10)?;
                }
                (0, 0..=63) | (1, 0..=95) => write(previous + 32)?,
                (0, 64..=95) => write(previous - 64)?,
                _ if was_shifted => return None,
                (_, SHIFT) => {
                    shifted = true;
                    other = 1 - set;
                }
                (0 | 1, 99) => set = 2,
                (0 | 2, 100) => set = 1,
                (1 | 2, 101) => set = 0,
                _ => return None,
            }
        } else if position == 1 {
            set = previous - START_A;
        }
        previous = value;
    }
    None
}

/// The character whose pattern fits six widths given in modules. The first one must be a start
/// character and the others must not.
fn closest(widths: [f32; 6], start: bool) -> Option<u32> {
    let (mut best, mut second) = ((f32::MAX, 0), f32::MAX);
    for value in 0..=STOP {
        let d = distance(&widths, (0..6).map(|i| element(value, i)));
        if d < best.0 {
            second = best.0;
            best = (d, value);
        } else if d < second {
            second = d;
        }
    }
    let kind = (START_A..=START_C).contains(&best.1) == start;
    (kind && best.0 < FIT && second - best.0 > MARGIN).then_some(best.1)
}
