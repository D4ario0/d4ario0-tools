
//! Data segments: numeric, alphanumeric, bytes and character sets (ECI).

use crate::symbol::Symbol;

const ALPHANUMERIC: &[u8; 45] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
/// ECI number of UTF-8. Text without an ECI is read as UTF-8.
const UTF8: u32 = 26;

struct Bits<'a> {
    data: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    /// The next `count` bits, at most 16.
    fn read(&mut self, count: usize) -> Option<u32> {
        if self.at + count > self.data.len() * 8 {
            return None;
        }
        let byte = |i: usize| self.data.get(self.at / 8 + i).map_or(0, |&b| b as u32);
        let window = byte(0) << 16 | byte(1) << 8 | byte(2);
        let value = window >> (24 - self.at % 8 - count) & ((1 << count) - 1);
        self.at += count;
        Some(value)
    }
}

impl Symbol {
    /// Parse the first `length` data bytes and write the segments to `out`. See `output` in lib.rs.
    pub fn text(&mut self, length: usize, version: usize) -> Option<i32> {
        let mut bits = Bits { data: &self.data[..length], at: 0 };
        let class = if version < 10 { 0 } else if version < 27 { 1 } else { 2 };
        let mut charset = UTF8;
        let mut end = 0;
        while let Some(mode) = bits.read(4) {
            if mode == 0 {
                break;
            }
            if mode == 7 {
                charset = bits.read(8)?;
                if charset >= 0x80 {
                    let (more, mask) = if charset < 0xc0 { (8, 0x3f) } else { (16, 0x1f) };
                    charset = (charset & mask) << more | bits.read(more)?;
                }
                continue;
            }
            // Bits of the count, and characters per group with their number of bits and values.
            let (count_bits, group, base) = match mode {
                1 => ([10, 12, 14][class], 3, 10),
                2 => ([9, 11, 13][class], 2, 45),
                4 => ([8, 16, 16][class], 1, 256),
                _ => return None,
            };
            let mut left = bits.read(count_bits)? as usize;
            if mode == 4 && (charset > 31 || self.charsets >> charset & 1 == 0) {
                return None;
            }
            let start = end + 3;
            let header = self.out.get_mut(end..start)?;
            header[0] = if mode == 4 { charset } else { UTF8 } as u8;
            end = start;
            while left > 0 {
                let n = left.min(group);
                let mut value = bits.read(match mode {
                    1 => 3 * n + 1,
                    2 => 5 * n + 1,
                    _ => 8,
                })?;
                for out in self.out.get_mut(end..end + n)?.iter_mut().rev() {
                    let digit = value % base;
                    value /= base;
                    *out = if mode == 4 { digit as u8 } else { ALPHANUMERIC[digit as usize] };
                }
                if value != 0 {
                    return None;
                }
                end += n;
                left -= n;
            }
            let written = ((end - start) as u16).to_le_bytes();
            self.out.get_mut(start - 2..start)?.copy_from_slice(&written);
        }
        Some(end as i32)
    }
}
