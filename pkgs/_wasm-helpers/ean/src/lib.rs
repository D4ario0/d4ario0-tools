//! Reader for EAN-13, UPC-A and EAN-8 (ISO/IEC 15420), for @d4ario0/barcode.
//!
//! UPC-A is EAN-13 with a leading zero, and EAN-8 uses the same digits, so one module reads all
//! three. A symbol counts only if its guards, quiet zones, every digit and the check digit fit, and
//! two rows of the image agree (`shared/linear.rs`).

#![no_std]

#[path = "../../shared/linear.rs"]
mod linear;
#[path = "../../shared/pixels.rs"]
mod pixels;

use linear::distance;
pub use linear::scratch_size;

/// Element widths of digits 0 to 9 in number set A, two bits each minus one, first element highest.
/// Set C has the same widths and set B has them mirrored.
const DIGITS: [u8; 10] = [
    0b10_01_00_00, 0b01_01_01_00, 0b01_00_01_01, 0b00_11_00_00, 0b00_00_10_01,
    0b00_01_10_00, 0b00_00_00_11, 0b00_10_00_01, 0b00_01_00_10, 0b10_00_00_01,
];
/// Number sets of the left half of EAN-13 by first digit; 1 is set B, the leftmost digit is bit 5.
const PARITY: [u8; 10] = [
    0b000000, 0b001011, 0b001101, 0b001110, 0b010011, 0b011001, 0b011100, 0b010101, 0b010110, 0b011010,
];
/// Narrowest light margin accepted on either side, in modules. The standard asks for 7 to 11.
const QUIET: f32 = 5.0;
/// Largest squared distance, in modules, between a digit and its pattern.
const FIT: f32 = 0.35;
/// How much farther the second best pattern must be.
const MARGIN: f32 = 0.35;

/// 13, 12 or 8: the digits of the format to look for.
static mut FORMAT: usize = 0;

/// Look for a symbol with `format` digits: 13 (EAN-13), 12 (UPC-A) or 8 (EAN-8). Returns the length
/// of the text at `output()`, or 0.
#[unsafe(no_mangle)]
pub extern "C" fn read(format: usize) -> usize {
    // SAFETY: wasm runs one call at a time.
    unsafe { FORMAT = format };
    linear::read()
}

/// Find a symbol in a row of widths and write its digits. Returns how many, or 0.
fn decode(runs: &[f32], out: &mut [u8]) -> usize {
    // SAFETY: only `read` writes it, before any row is decoded.
    let format = unsafe { FORMAT };
    let half = if format == 8 { 4 } else { 6 };
    let count = 3 + 4 * half + 5 + 4 * half + 3;
    let mut at = 0;
    while let Some(window) = runs.get(at..at + count + 2) {
        // The left quiet zone is over 1.5 times the guard's three modules; few places pass this.
        if window[0] > 1.5 * (window[1] + window[2] + window[3]) {
            if let Some(digits) = symbol(window, half) {
                let text = match format {
                    8 => digits.get(5..),
                    12 if digits[0] == 0 => digits.get(1..),
                    13 => digits.get(..),
                    _ => None,
                };
                if let Some(text) = text {
                    for (out, digit) in out.iter_mut().zip(text) {
                        *out = b'0' + digit;
                    }
                    return text.len();
                }
            }
        }
        at += 2;
    }
    0
}

/// Read the symbol that fills `window`, which starts and ends with the quiet zones. The digits are
/// aligned right: EAN-8 has five leading zeros.
fn symbol(window: &[f32], half: usize) -> Option<[u8; 13]> {
    let (left, rest) = window.split_first()?;
    let (right, runs) = rest.split_last()?;
    let module = runs.iter().sum::<f32>() / (14 * half + 11) as f32;
    if *left < QUIET * module || *right < QUIET * module {
        return None;
    }
    // Every guard element is one module wide, so the guards show how much wider than the spaces the
    // bars came out (ink spread, blur, exposure). That is then taken off every element.
    let center = 3 + 4 * half;
    let end = center + 5 + 4 * half;
    let guards = [0, 1, 2, center, center + 1, center + 2, center + 3, center + 4, end, end + 1, end + 2];
    let (mut bars, mut spaces) = (0.0, 0.0);
    for i in guards {
        *(if i % 2 == 0 { &mut bars } else { &mut spaces }) += *runs.get(i)?;
    }
    let growth = (bars / 6.0 - spaces / 5.0) / 2.0;
    let width = |i: usize| Some(runs.get(i)? + if i % 2 == 0 { -growth } else { growth });
    for i in guards {
        if !(0.5..1.6).contains(&(width(i)? / module)) {
            return None;
        }
    }

    let mut digits = [0; 13];
    let mut parity = 0;
    for k in 0..2 * half {
        let at = 3 + 4 * k + if k < half { 0 } else { 5 };
        let widths = [width(at)?, width(at + 1)?, width(at + 2)?, width(at + 3)?];
        let (digit, mirrored) = digit(widths, module, k < half && half == 6)?;
        *digits.get_mut(13 - 2 * half + k)? = digit;
        if k < half {
            parity = parity << 1 | mirrored as u8;
        }
    }
    if half == 6 {
        digits[0] = PARITY.iter().position(|&p| p == parity)? as u8;
    }
    let sum: u32 = digits.iter().enumerate().map(|(i, &d)| d as u32 * if i % 2 == 0 { 1 } else { 3 }).sum();
    (sum % 10 == 0).then_some(digits)
}

/// The digit whose pattern fits four widths, and whether it is mirrored (number set B).
fn digit(widths: [f32; 4], module: f32, mirrors: bool) -> Option<(u8, bool)> {
    let scale = 7.0 / widths.iter().sum::<f32>();
    // The tilt of the code changes its scale from end to end, but not by this much.
    if !(0.7..1.4).contains(&(scale * module)) {
        return None;
    }
    let widths = widths.map(|w| w * scale);
    let (mut best, mut second) = ((f32::MAX, 0, false), f32::MAX);
    for (value, &pattern) in DIGITS.iter().enumerate() {
        for mirrored in [false, true] {
            if mirrored && !mirrors {
                break;
            }
            let element = |i: u32| (pattern as u32 >> (2 * if mirrored { i } else { 3 - i }) & 3) + 1;
            let d = distance(&widths, (0..4).map(element));
            if d < best.0 {
                second = best.0;
                best = (d, value as u8, mirrored);
            } else if d < second {
                second = d;
            }
        }
    }
    (best.0 < FIT && second - best.0 > MARGIN).then_some((best.1, best.2))
}
