
//! From sampled modules to data: format, unmasking, block interleaving and Reed-Solomon.

pub const MAX_SIZE: usize = 177;
/// Codewords of version 40.
const MAX_CODEWORDS: usize = 3706;
/// Enough for the 7,089 digits of version 40 and the segment headers.
pub const MAX_OUT: usize = 8192;

/// Error correction codewords per block, then blocks,
/// by version. The levels are in the order of their format bits: M, L, H, Q.
const WORDS: [[u8; 40]; 4] = [
    [
        10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26,
        26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
    ],
    [
        7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28,
        28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    ],
    [
        17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28,
        30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    ],
    [
        13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30,
        28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    ],
];
const BLOCKS: [[u8; 40]; 4] = [
    [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
    [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
];

/// Format and version numbers come with check bits; up to three wrong bits are tolerated.
const RADIUS: u32 = 3;

/// Small and often used fields come first, where their addresses take fewer bytes of code.
#[repr(C)]
pub struct Symbol {
    /// The ECI numbers the host can decode, one bit each.
    pub charsets: u32,
    /// Powers of alpha in GF(256), twice, so that the sum of two logarithms needs no modulo.
    exp: [u8; 512],
    log: [u8; 256],
    codewords: [u8; MAX_CODEWORDS],
    pub data: [u8; MAX_CODEWORDS],
    pub out: [u8; MAX_OUT],
    /// Sampled modules, 1 for dark, `size` per row.
    pub grid: [u8; MAX_SIZE * MAX_SIZE],
    /// 1 where a module holds no data.
    function: [u8; MAX_SIZE * MAX_SIZE],
}

impl Symbol {
    pub const NEW: Symbol = Symbol {
        grid: [0; MAX_SIZE * MAX_SIZE],
        function: [0; MAX_SIZE * MAX_SIZE],
        codewords: [0; MAX_CODEWORDS],
        data: [0; MAX_CODEWORDS],
        out: [0; MAX_OUT],
        charsets: 0,
        exp: [0; 512],
        log: [0; 256],
    };

    /// Read the sampled modules, as they are and then as a mirror image. Returns the length at `out`.
    pub fn decode(&mut self, size: usize) -> Option<i32> {
        if let Some(length) = self.decode_oriented(size) {
            return Some(length);
        }
        for y in 1..size {
            for x in 0..y {
                self.grid.swap(y * size + x, x * size + y);
            }
        }
        self.decode_oriented(size)
    }

    /// Bits of the grid, lowest first.
    fn bits(&self, size: usize, count: usize, at: impl Fn(usize) -> (usize, usize)) -> u32 {
        (0..count).fold(0, |bits, i| {
            let (x, y) = at(i);
            bits | (self.grid[y * size + x] as u32) << i
        })
    }

    /// Whether one copy of the version number matches the size. True below version 7, which has none.
    pub fn version_fits(&self, size: usize) -> bool {
        let version = (size - 17) / 4;
        let expected = check_bits(version as u32, 12, 0b1_1111_0010_0101);
        let near = |bits: u32| (bits ^ expected).count_ones() <= RADIUS;
        version < 7
            || near(self.bits(size, 18, |i| (size - 11 + i % 3, i / 3)))
            || near(self.bits(size, 18, |i| (i / 3, size - 11 + i % 3)))
    }

    fn decode_oriented(&mut self, size: usize) -> Option<i32> {
        if !self.version_fits(size) {
            return None;
        }
        let a = self.bits(size, 15, |i| match i {
            0..6 => (8, i),
            6..8 => (8, i + 1),
            8 => (7, 8),
            _ => (14 - i, 8),
        });
        let b = self.bits(size, 15, |i| if i < 8 { (size - 1 - i, 8) } else { (8, size - 15 + i) });
        // Formats differ in at least seven bits, so at most one is this near to each copy.
        let nearest = |bits: u32| {
            (0..32).find_map(|format| {
                let wrong = (check_bits(format, 10, 0b101_0011_0111) ^ 0b101_0100_0001_0010 ^ bits).count_ones();
                (wrong <= RADIUS).then_some((wrong, format))
            })
        };
        let (mut first, mut second) = (nearest(a), nearest(b));
        // The copy with fewer wrong bits goes first.
        if second.is_some_and(|b| first.is_none_or(|a| b.0 < a.0)) {
            (first, second) = (second, first);
        }
        let (_, format) = first?;
        if let Some(length) = self.decode_format(size, format as usize) {
            return Some(length);
        }
        let (_, other) = second?;
        if other == format { None } else { self.decode_format(size, other as usize) }
    }

    fn decode_format(&mut self, size: usize, format: usize) -> Option<i32> {
        let version = (size - 17) / 4;
        self.draw_function(size);
        let total = self.extract(size, format & 7);
        let words = WORDS[format >> 3][version - 1] as usize;
        let blocks = BLOCKS[format >> 3][version - 1] as usize;
        let short = total / blocks - words;
        let short_blocks = blocks - total % blocks;
        let data_length = total - words * blocks;
        let mut end = 0;
        for block in 0..blocks {
            // Codewords are interleaved: the first of every block, then the second, and so on. Only
            // the long blocks take part in the last round of data.
            let mut bytes = [0; 256];
            let long = (block >= short_blocks) as usize;
            let length = short + long;
            for i in 0..length + words {
                bytes[i] = self.codewords[if i < short {
                    i * blocks + block
                } else if i < length {
                    i * blocks + block - short_blocks
                } else {
                    data_length + (i - length) * blocks + block
                }];
            }
            self.correct(&mut bytes, length + words, words)?;
            self.data[end..end + length].copy_from_slice(&bytes[..length]);
            end += length;
        }
        self.text(data_length, version)
    }

    fn fill(&mut self, size: usize, x: usize, y: usize, width: usize, height: usize) {
        for row in y..y + height {
            self.function[row * size + x..][..width].fill(1);
        }
    }

    /// Mark the modules that hold no data.
    fn draw_function(&mut self, size: usize) {
        self.function[..size * size].fill(0);
        // Finder patterns, with their margins and the format bits next to them.
        self.fill(size, 0, 0, 9, 9);
        self.fill(size, size - 8, 0, 8, 9);
        self.fill(size, 0, size - 8, 9, 8);
        // Timing tracks.
        self.fill(size, 6, 0, 1, size);
        self.fill(size, 0, 6, size, 1);
        let (positions, count) = alignments(size);
        let last = size - 7;
        for &y in &positions[..count] {
            for &x in &positions[..count] {
                if !(x == 6 && (y == 6 || y == last) || x == last && y == 6) {
                    self.fill(size, x - 2, y - 2, 5, 5);
                }
            }
        }
        if size >= 45 {
            self.fill(size, size - 11, 0, 3, 6);
            self.fill(size, 0, size - 11, 6, 3);
        }
    }

    /// Collect the codewords along the zigzag of column pairs, unmasked. Returns how many there are.
    fn extract(&mut self, size: usize, mask: usize) -> usize {
        let mut bit = 0;
        let mut acc = 0;
        let mut up = true;
        let mut right = size - 1;
        while right > 0 {
            // The vertical timing track is not part of any pair.
            if right == 6 {
                right = 5;
            }
            for i in 0..size {
                let y = if up { size - 1 - i } else { i };
                for x in [right, right - 1] {
                    let at = y * size + x;
                    if self.function[at] != 0 {
                        continue;
                    }
                    acc = acc << 1 | self.grid[at] ^ masked(mask, x, y) as u8;
                    bit += 1;
                    if bit % 8 == 0 {
                        self.codewords[bit / 8 - 1] = acc;
                    }
                }
            }
            up = !up;
            right = right.saturating_sub(2);
        }
        bit / 8
    }

    #[inline(never)]
    fn mul(&self, a: u8, b: u8) -> u8 {
        if a == 0 || b == 0 { 0 } else { self.exp[self.log[a as usize] as usize + self.log[b as usize] as usize] }
    }

    fn inv(&self, a: u8) -> u8 {
        self.exp[255 - self.log[a as usize] as usize]
    }

    /// The value at `x` of a polynomial with the lowest coefficient first.
    fn eval<'a>(&self, poly: impl DoubleEndedIterator<Item = &'a u8>, x: u8) -> u8 {
        poly.rev().fold(0, |value, &c| self.mul(value, x) ^ c)
    }

    /// Correct the first `length` bytes, of which the last `words` are check bytes.
    fn correct(&mut self, block: &mut [u8; 256], length: usize, words: usize) -> Option<()> {
        if self.exp[0] == 0 {
            let mut x = 1u32;
            for i in 0..255 {
                self.exp[i] = x as u8;
                self.exp[i + 255] = x as u8;
                self.log[x as usize & 255] = i as u8;
                x <<= 1;
                if x > 255 {
                    x ^= 0x11d;
                }
            }
        }
        let mut syndromes = [0; 32];
        let mut dirty = 0;
        for i in 0..words {
            syndromes[i] = self.eval(block[..length].iter().rev(), self.exp[i]);
            dirty |= syndromes[i];
        }
        if dirty == 0 {
            return Some(());
        }
        // Berlekamp-Massey: `sigma` becomes the polynomial whose roots are the error locations.
        let mut sigma = [0; 32];
        let mut previous = [0; 32];
        sigma[0] = 1;
        previous[0] = 1;
        let mut degree = 0;
        let mut shift = 1;
        let mut discrepancy = 1;
        for n in 0..words {
            let mut delta = 0;
            for i in 0..=degree {
                delta ^= self.mul(sigma[i], syndromes[n - i]);
            }
            if delta != 0 {
                let coefficient = self.mul(delta, self.inv(discrepancy));
                let old = sigma;
                for i in shift..32 {
                    sigma[i] ^= self.mul(coefficient, previous[i - shift]);
                }
                if 2 * degree <= n {
                    previous = old;
                    degree = n + 1 - degree;
                    discrepancy = delta;
                    shift = 0;
                }
            }
            shift += 1;
        }
        let errors = sigma.iter().rposition(|&c| c != 0)?;
        if errors == 0 || 2 * errors > words {
            return None;
        }
        // Forney: the error values come from omega = sigma * syndromes.
        let mut omega = [0; 32];
        for i in 0..=errors {
            for j in 0..words - i {
                omega[i + j] ^= self.mul(sigma[i], syndromes[j]);
            }
        }
        // Inverse error locations.
        let mut roots = [0; 32];
        let mut count = 0;
        for i in 1..=255 {
            if count < errors && self.eval(sigma.iter(), i) == 0 {
                roots[count] = i;
                count += 1;
            }
        }
        if count != errors {
            return None;
        }
        for &root in &roots[..count] {
            let at = (length - 1).checked_sub(self.log[self.inv(root) as usize] as usize)?;
            let mut denominator = 1;
            for &other in &roots[..count] {
                if other != root {
                    denominator = self.mul(denominator, 1 ^ self.mul(self.inv(other), root));
                }
            }
            block[at] ^= self.mul(self.eval(omega.iter(), root), self.inv(denominator));
        }
        Some(())
    }
}

/// `value` followed by the `count` check bits that `generator` gives.
fn check_bits(value: u32, count: u32, generator: u32) -> u32 {
    let mut d = value;
    for _ in 0..count {
        d = d << 1 ^ (d >> (count - 1)) * generator;
    }
    value << count | d
}

/// Centers of the alignment patterns on each axis, and how many there are.
pub fn alignments(size: usize) -> ([usize; 7], usize) {
    let mut positions = [6; 7];
    if size < 25 {
        return (positions, 0);
    }
    let span = size - 13;
    let count = crate::detect::ceil_div(span, 28);
    let mut step = span / count;
    if step % 2 == 1 {
        step += 1;
    } else if span % count * 2 >= count {
        step += 2;
    }
    for i in 1..=count.min(6) {
        positions[i] = size - 7 - (count - i) * step;
    }
    (positions, count.min(6) + 1)
}

/// Whether a mask pattern flips a module.
fn masked(mask: usize, x: usize, y: usize) -> bool {
    let product = x * y;
    0 == match mask {
        0 => (x + y) % 2,
        1 => y % 2,
        2 => x % 3,
        3 => (x + y) % 3,
        4 => (y / 2 + x / 3) % 2,
        5 => product % 6,
        6 => (product % 2 + product % 3) % 2,
        _ => ((x + y) % 2 + product % 3) % 2,
    }
}
