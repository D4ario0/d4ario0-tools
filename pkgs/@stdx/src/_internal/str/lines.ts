/**
 * Split lazily at LF, CRLF or CR, keeping each line's own ending so the pieces join back to the original.
 *
 * @param v - The text.
 * @example
 * ```ts
 * [...Str.linesWithSeparators("a\r\nb\nc")]; // ["a\r\n", "b\n", "c"]
 * ```
 * @category lines
 */
export function* linesWithSeparators(v: string): Generator<string> {
  let start = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] !== "\r" && v[i] !== "\n") continue;
    if (v[i] === "\r" && v[i + 1] === "\n") i++;
    yield v.slice(start, i + 1);
    start = i + 1;
  }
  if (start < v.length) yield v.slice(start);
}

/**
 * Split lazily into lines without their endings. A trailing line break ends the last line and does
 * not add an empty one.
 *
 * @param v - The text.
 * @example
 * ```ts
 * [...Str.linesIterator("a\r\nb\n")]; // ["a", "b"]
 * ```
 * @category lines
 */
export function* linesIterator(v: string): Generator<string> {
  for (const line of linesWithSeparators(v)) yield line.replace(/(?:\r\n?|\n)$/, "");
}

/**
 * Remove leading whitespace and the marker from every line that starts with the marker (after
 * whitespace). Other lines are kept as they are.
 *
 * @param v - The text.
 * @param marker - The margin character or string.
 * @example
 * ```ts
 * Str.stripMarginWith("  >a\n  b", ">"); // "a\n  b"
 * ```
 * @category lines
 */
export const stripMarginWith = (v: string, marker: string): string => {
  let out = "";
  for (const line of linesWithSeparators(v)) {
    const content = line.trimStart();
    out += marker && content.startsWith(marker) ? content.slice(marker.length) : line;
  }
  return out;
};

/**
 * Strip a `|` margin so indented multi-line text can sit inside code without its indentation.
 *
 * @param v - The text.
 * @example
 * ```ts
 * Str.stripMargin(`
 *   |SELECT *
 *   |FROM users`); // "\nSELECT *\nFROM users"
 * ```
 * @category lines
 */
export const stripMargin = (v: string) => stripMarginWith(v, "|");
