/**
 * Parse XML 1.0 into a tree, stream events or matching elements, validate
 * against a schema and write Canonical XML 1.0.
 *
 * {@link parse} resolves namespaces. Event readers and schema decoders do not.
 * Readers reject DTDs, resolve only predefined entities and character references,
 * drop comments and processing instructions, and treat CDATA as text. Streams
 * yield a final {@link ParseError} for malformed XML.
 *
 * {@link Element} updates mutate the tree. Clone it first to preserve the original.
 * {@link Element.canonical} writes inclusive canonical XML without comments.
 * Default namespaces and prefixed attributes return a {@link WriteError}.
 *
 * @example
 * ```ts
 * import { Xml } from "@d4ario0/stdx";
 *
 * const doc = Xml.parse('<r xmlns="urn:x"><item id="1">hello</item></r>').getOrThrow();
 * doc.uri; // "urn:x"
 * doc.get("item")!.getAttr("id"); // "1"
 * doc.get("item")!.value(); // "hello"
 *
 * new Xml.Element("a").attr("z", "1").attr("b", "2").canonical().getOrThrow();
 * // '<a b="2" z="1"></a>'
 * ```
 *
 * @module
 */

import { AsyncResult, Result } from "../Result.ts";
import { XmlParseError as ParseError, XmlShapeError as ShapeError, XmlWriteError as WriteError } from "./EncodingError.ts";
export { ParseError, ShapeError, WriteError };
import type { Source } from "../Stream/AsyncIter.ts";
import * as Schema from "../Schema.ts";
import type { StandardSchemaV1 } from "../Schema.ts";

/**
 * Limits for {@link parse}, {@link events} and {@link eventsAsync}, which guard against hostile
 * or runaway input.
 *
 * @category configuration
 */
export interface ParseOptions {
  /** Longest accepted input, in UTF-16 code units, summed over all chunks. Default: 16 Mi. */
  readonly maxInput?: number;
  /** Deepest accepted element nesting. Default: 256. */
  readonly maxDepth?: number;
}

// ----------------------------------------------------------------------------
// Names and characters
// ----------------------------------------------------------------------------

// XML 1.0 (Fifth Edition) §2.3 NameStartChar and NameChar, without ":", which Namespaces in
// XML reserves as the prefix separator.
const NAME_START =
  "A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D" +
  "\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}";
const NAME_CHAR = /* @__PURE__ */ (() => `${NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040`)();
const NCNAME_SOURCE = /* @__PURE__ */ (() => `[${NAME_START}][${NAME_CHAR}]*`)();
/** A name without a prefix: a namespace prefix or a local name. */
const NCNAME = /* @__PURE__ */ (() => new RegExp(`^${NCNAME_SOURCE}$`, "u"))();
/** An element or attribute name, `local` or `prefix:local`. */
const QNAME = /* @__PURE__ */ (() => new RegExp(`^(?:${NCNAME_SOURCE}:)?${NCNAME_SOURCE}$`, "u"))();
const NAME_END = /[ \t\n\r/>=<"'&]/;

// XML 1.0 Char: TAB, LF, CR, U+0020–U+D7FF, U+E000–U+FFFD, U+10000–U+10FFFF. A lone surrogate
// cannot be encoded as UTF-8 either, so it is refused too.
const INVALID_CHAR =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

// Cheap pre-check: no `u` flag (that is slow on non-ASCII text) plus `isWellFormed`. Only when it
// finds something does the precise `INVALID_CHAR` run, to locate and name the offender.
const INVALID_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;
const findInvalid = (t: string): RegExpExecArray | null =>
  INVALID_CONTROL.test(t) || !t.isWellFormed() ? INVALID_CHAR.exec(t) : null;

// ASCII name characters: bit 1 = may start a name, bit 2 = may continue one. ":" and everything
// outside ASCII are left to the full QNAME check.
const ASCII_NAME = /* @__PURE__ */ (() => {
  const table = new Uint8Array(128);
  for (let c = 0; c < 128; c++) {
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95) table[c] = 3;
    else if ((c >= 48 && c <= 57) || c === 45 || c === 46) table[c] = 2;
  }
  return table;
})();
// Characters that end a name: space, TAB, LF, CR, / > = < " ' &
const NAME_STOP = /* @__PURE__ */ (() => {
  const table = new Uint8Array(128);
  for (const c of [32, 9, 10, 13, 47, 62, 61, 60, 34, 39, 38]) table[c] = 1;
  return table;
})();

const isChar = (code: number) =>
  code === 0x9 ||
  code === 0xa ||
  code === 0xd ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  (code >= 0x10000 && code <= 0x10ffff);

const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

const XML_DECL =
  /^<\?xml[ \n]+version[ \n]*=[ \n]*(?:"1\.[0-9]+"|'1\.[0-9]+')(?:[ \n]+encoding[ \n]*=[ \n]*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:[ \n]+standalone[ \n]*=[ \n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \n]*\?>/;

// ----------------------------------------------------------------------------
// Scanner
// ----------------------------------------------------------------------------

/**
 * One token of a well-formed document, in document order. A self-closing tag yields a `start`
 * and an `end`. Text events carry decoded text (entities resolved, CDATA included); adjacent text
 * may arrive as several events.
 *
 * @category types
 */
export type Event =
  | { readonly type: "start"; readonly name: string; readonly attrs: ReadonlyArray<readonly [string, string]> }
  | { readonly type: "end"; readonly name: string }
  | { readonly type: "text"; readonly text: string };

/** The `line`/`column` of `index` in `buf`, whose first character sits at `line0`/`col0`. */
const positionError = (
  buf: string,
  index: number,
  message: string,
  line0: number,
  col0: number,
): ParseError => {
  let line = line0;
  let last = -1;
  for (let n = buf.indexOf("\n"); n >= 0 && n < index; n = buf.indexOf("\n", n + 1)) {
    line++;
    last = n;
  }
  return new ParseError({ message, line, column: last < 0 ? col0 + index : index - last });
};

const toParseError = (e: unknown): ParseError =>
  e instanceof ParseError ? e : new ParseError({ message: String(e) });

/**
 * Where a token that is still arriving will end, so each new piece of input is scanned once
 * rather than the whole token being rescanned: a terminator string, or the `>` of a start tag
 * (which may be hidden inside a quoted attribute value).
 */
type Frame =
  | { readonly kind: "term"; readonly term: string; tail: string }
  | { readonly kind: "tag"; quote: number };

/** Index just past the `>` that ends a start tag in `text[from..]`, or -1. Tracks quotes in `f`. */
const tagEnd = (text: string, from: number, f: { quote: number }): number => {
  let q = f.quote;
  for (let k = from; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (q !== 0) {
      if (c === q) q = 0;
    } else if (c === 34 || c === 39) {
      q = c;
    } else if (c === 62) {
      f.quote = 0;
      return k + 1;
    }
  }
  f.quote = q;
  return -1;
};

/** Whether `t` completes a terminator-delimited token. Remembers a tail so a split terminator is found. */
const termFound = (f: { term: string; tail: string }, t: string): boolean => {
  const hay = f.tail + t;
  if (hay.includes(f.term)) return true;
  f.tail = f.term.length > 1 ? hay.slice(-(f.term.length - 1)) : "";
  return false;
};

const MARKERS = ["<!--", "<![CDATA[", "<!DOCTYPE"];
/** Whether `rest` (starting at a `<`) is too short to tell which kind of token it begins. */
const needsMore = (rest: string): boolean =>
  rest.length === 1 ||
  (rest.startsWith("<!") && MARKERS.some((m) => m.length > rest.length && m.startsWith(rest)));

interface Scanner {
  /** Add text. Throws a `ParseError` for invalid characters or when the input is too large. */
  feed(chunk: string): void;
  /** No more input is coming. */
  finish(): void;
  /** Emit events for everything complete so far. Returns `true` when the document has ended, `false` when it needs more input. */
  run(): Generator<Event, boolean, undefined>;
}

/**
 * The scanner as a resumable state machine. Text is `feed`-ed in pieces; `run` emits events for
 * every complete token and returns `false` when it needs more. Tokens are atomic: a token that is
 * not fully buffered is parked (see {@link Frame}) and parsed once its end arrives, so no work is
 * repeated and a hostile chunking cannot make it quadratic. Parsing the whole input is the same
 * machine with `eof` already set, which skips all of this bookkeeping.
 */
/**
 * `wants(name)` is asked at each start tag outside a skipped subtree; answering `false` makes the
 * scanner check that element and everything in it as usual but emit no events for it. With
 * `unchecked`, the content of such an element is only stepped over: tags are counted and nothing
 * inside is validated (its own start tag still is, and so is every character).
 */
type Wants = (name: string) => boolean;

const createScanner = (options: ParseOptions | undefined, wants?: Wants, unchecked = false): Scanner => {
  const maxInput = options?.maxInput ?? 16 * 1024 * 1024;
  const maxDepth = options?.maxDepth ?? 256;

  let s = ""; // unconsumed text; s[i] is the cursor
  let i = 0;
  let eof = false;
  let first = true; // the next chunk may begin with a BOM
  let total = 0;
  let carry = ""; // a trailing CR or high surrogate, held until its other half arrives
  let line0 = 1; // line and column of s[0]
  let col0 = 1;
  let phase = 0; // 0 prolog, 1 content, 2 epilog
  let started = false; // the XML declaration has been dealt with
  const stack: string[] = [];
  let quiet = -1; // stack depth of the element whose subtree is being skipped, or -1
  let skipDepth = 0; // open elements inside an unchecked skip (the skipped element counts)
  let skipName = "";
  let waiting: { parts: string[]; frame: Frame } | null = null;

  const fail = (message: string): never => {
    throw positionError(s, i, message, line0, col0);
  };
  const badChar = (buf: string, index: number, ch: string) =>
    positionError(
      buf,
      index,
      `character U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")} is not allowed in XML`,
      line0,
      col0,
    );

  /** Forget `s[0..i)`, keeping the line and column of what remains. */
  const consume = () => {
    if (i === 0) return;
    const dropped = s.slice(0, i);
    const nl = dropped.lastIndexOf("\n");
    if (nl < 0) {
      col0 += dropped.length;
    } else {
      col0 = dropped.length - nl;
      for (let n = dropped.indexOf("\n"); n >= 0; n = dropped.indexOf("\n", n + 1)) line0++;
    }
    s = s.slice(i);
    i = 0;
  };

  /** Park the token at the cursor until its end arrives. */
  const park = (frame: Frame) => {
    consume();
    waiting = { parts: [s], frame };
    s = "";
  };
  /** The token at the cursor ends in `term` (searched from `from`), or no more input is coming. */
  const hasEnd = (term: string, from: number): boolean => {
    if (eof || s.indexOf(term, from) >= 0) return true;
    park({ kind: "term", term, tail: s.slice(Math.max(from, s.length - (term.length - 1))) });
    return false;
  };
  /** The start tag at the cursor is closed, or no more input is coming. */
  const hasTagEnd = (from: number): boolean => {
    if (eof) return true;
    const f = { kind: "tag" as const, quote: 0 };
    if (tagEnd(s, from, f) >= 0) return true;
    park(f);
    return false;
  };

  /** Add normalized, validated text. */
  const accept = (t: string) => {
    if (waiting) {
      const w = waiting;
      const bad = findInvalid(t);
      if (bad) {
        const joined = w.parts.join("");
        throw badChar(joined + t, joined.length + bad.index, bad[0]);
      }
      const done = w.frame.kind === "term" ? termFound(w.frame, t) : tagEnd(t, 0, w.frame) >= 0;
      if (!done) {
        w.parts.push(t);
        return;
      }
      s = w.parts.join("") + t;
      i = 0;
      waiting = null;
      return;
    }
    consume();
    const start = s.length;
    s += t;
    const bad = findInvalid(t);
    if (bad) throw badChar(s, start + bad.index, bad[0]);
  };

  const feed = (chunk: string) => {
    total += chunk.length;
    if (total > maxInput) throw new ParseError({ message: "input too large" });
    let t = carry + chunk;
    carry = "";
    if (first && t.length > 0) {
      first = false;
      if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
    }
    if (t.length > 0) {
      const c = t.charCodeAt(t.length - 1);
      // A CR may be half of CRLF and a high surrogate half of a pair: wait for the rest.
      if (c === 13 || (c >= 0xd800 && c <= 0xdbff)) {
        carry = t[t.length - 1]!;
        t = t.slice(0, -1);
      }
    }
    // Line endings: \r\n and lone \r become \n (XML 1.0 §2.11). Literal CR cannot survive this.
    if (t.length > 0) accept(t.replace(/\r\n?/g, "\n"));
  };

  const finish = () => {
    if (carry) {
      const c = carry;
      carry = "";
      accept(c === "\r" ? "\n" : c); // a lone surrogate is reported as an invalid character
    }
    if (waiting) {
      s = waiting.parts.join("");
      i = 0;
      waiting = null;
    }
    eof = true;
  };

  const at = (prefix: string) => s.startsWith(prefix, i);
  const skipWs = () => {
    while (i < s.length && (s[i] === " " || s[i] === "\t" || s[i] === "\n")) i++;
  };
  /** Moves past `end` and returns what came before it. */
  const until = (end: string, what: string) => {
    const n = s.indexOf(end, i);
    if (n < 0) return fail(`unterminated ${what}`);
    const out = s.slice(i, n);
    i = n + end.length;
    return out;
  };
  const readName = () => {
    const start = i;
    // One pass: stop at a delimiter and note whether every character is plain ASCII, in which
    // case the name is valid without the (slow) regex.
    let plain = true;
    let first = true;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (c < 128) {
        if (NAME_STOP[c] === 1) break;
        if ((ASCII_NAME[c]! & (first ? 1 : 2)) === 0) plain = false;
      } else plain = false;
      first = false;
      i++;
    }
    const name = s.slice(start, i);
    if (!(plain && i > start) && !QNAME.test(name)) {
      i = start;
      fail(`invalid name ${JSON.stringify(name.length > 40 ? `${name.slice(0, 40)}…` : name)}`);
    }
    return name;
  };
  const comment = () => {
    i += 4;
    const body = until("-->", "comment");
    if (body.includes("--") || body.endsWith("-")) fail("'--' is not allowed in a comment");
  };
  const processingInstruction = () => {
    i += 2;
    const start = i;
    while (i < s.length && !/[ \t\n?]/.test(s[i]!)) i++;
    const target = s.slice(start, i);
    if (!NCNAME.test(target)) {
      i = start;
      fail(`invalid processing instruction target ${JSON.stringify(target.slice(0, 40))}`);
    }
    if (target.toLowerCase() === "xml") {
      i = start - 2;
      fail("misplaced XML declaration");
    }
    until("?>", "processing instruction");
  };
  /**
   * The five predefined entities and character references. `at` is where `raw` starts in `s`,
   * so an error points at the offending `&` and not at the start of the run of text.
   */
  const decode = (raw: string, at: number) => {
    let out = "";
    let from = 0;
    for (let amp = raw.indexOf("&"); amp >= 0; amp = raw.indexOf("&", from)) {
      out += raw.slice(from, amp);
      // A reference is `&name;` with no `&` inside and a short name (the longest real one is
      // `&#x10FFFF;`); anything else is unterminated. This also lets streaming decide how much
      // text it must hold back without seeing the rest.
      const semi = raw.indexOf(";", amp + 1);
      const next = raw.indexOf("&", amp + 1);
      if (semi < 0 || semi - amp > 32 || (next >= 0 && next < semi)) {
        i = at + amp;
        fail("unterminated entity");
      }
      const entity = raw.slice(amp + 1, semi);
      from = semi + 1;
      // Own keys only: `&toString;` must not resolve through Object.prototype.
      const named = Object.hasOwn(ENTITIES, entity) ? ENTITIES[entity] : undefined;
      if (named !== undefined) {
        out += named;
        continue;
      }
      const code = /^#x[0-9a-fA-F]+$/.test(entity)
        ? Number.parseInt(entity.slice(2), 16)
        : /^#[0-9]+$/.test(entity)
          ? Number.parseInt(entity.slice(1), 10)
          : Number.NaN;
      if (!isChar(code)) {
        i = at + amp;
        fail(`unknown entity &${entity};`);
      }
      out += String.fromCodePoint(code);
    }
    return out + raw.slice(from);
  };
  /**
   * Decode a run of text, which must not contain `]]>`. When it has several problems the
   * earliest one is reported, however the text happens to be split into pieces.
   */
  const decodeText = (raw: string, at: number) => {
    const n = raw.indexOf("]]>");
    const text = decode(n < 0 ? raw : raw.slice(0, n), at);
    if (n >= 0) {
      i = at + n;
      fail("']]>' is not allowed in text");
    }
    return text;
  };

  function* run(): Generator<Event, boolean, undefined> {
    if (waiting) return false;
    for (;;) {
      if (phase !== 1) {
        // Prolog and epilog: only whitespace, comments and processing instructions, then (in the
        // prolog) the root element.
        if (phase === 0 && !started) {
          // The XML declaration is only allowed at the very start, before any whitespace.
          if (!eof && s.length < 6 && "<?xml".startsWith(s.slice(0, 5))) return false;
          if (s.startsWith("<?xml") && /[ \n]/.test(s[5] ?? "")) {
            if (!hasEnd("?>", 5)) return false;
            const decl = XML_DECL.exec(s);
            if (!decl) fail("malformed XML declaration");
            else i = decl[0].length;
          }
          started = true;
        }
        skipWs();
        if (i >= s.length) {
          if (!eof) return false;
          if (phase === 0) fail("expected the root element");
          return true;
        }
        if (s.charCodeAt(i) !== 60) {
          fail(phase === 0 ? "expected the root element" : "content after the root element");
        }
        if (!eof && s.length - i < 9 && needsMore(s.slice(i))) return false;
        if (at("<?")) {
          if (!hasEnd("?>", i + 2)) return false;
          processingInstruction();
          continue;
        }
        if (at("<!--")) {
          if (!hasEnd("-->", i + 4)) return false;
          comment();
          continue;
        }
        if (at("<!DOCTYPE")) fail("DTDs are not accepted");
        if (at("<!")) fail("unexpected markup");
        if (phase === 2) fail("content after the root element");
        if (at("</")) fail("expected the root element");
        phase = 1; // the root start tag follows
      }

      if (skipDepth > 0) {
        // Unchecked skip: step over tokens without looking inside them.
        if (i >= s.length) {
          if (!eof) return false;
          fail(`<${skipName}> is not closed`);
        }
        if (s.charCodeAt(i) !== 60) {
          const lt = s.indexOf("<", i);
          i = lt < 0 ? s.length : lt;
          continue;
        }
        if (!eof && s.length - i < 9 && needsMore(s.slice(i))) return false;
        if (at("<!--")) {
          if (!hasEnd("-->", i + 4)) return false;
          const end = s.indexOf("-->", i + 4);
          if (end < 0) fail("unterminated comment");
          i = end + 3;
        } else if (at("<![CDATA[")) {
          if (!hasEnd("]]>", i + 9)) return false;
          const end = s.indexOf("]]>", i + 9);
          if (end < 0) fail("unterminated CDATA section");
          i = end + 3;
        } else if (at("<?")) {
          if (!hasEnd("?>", i + 2)) return false;
          const end = s.indexOf("?>", i + 2);
          if (end < 0) fail("unterminated processing instruction");
          i = end + 2;
        } else if (at("<!")) {
          fail(at("<!DOCTYPE") ? "DTDs are not accepted" : "unexpected markup");
        } else if (at("</")) {
          if (!hasEnd(">", i + 2)) return false;
          const end = s.indexOf(">", i + 2);
          if (end < 0) fail("malformed end tag");
          i = end + 1;
          skipDepth--;
        } else {
          if (!hasTagEnd(i + 1)) return false;
          const end = tagEnd(s, i + 1, { quote: 0 });
          if (end < 0) fail("start tag is not closed");
          if (s.charCodeAt(end - 2) !== 47) skipDepth++;
          i = end;
        }
        continue;
      }
      if (!eof && s.length - i < 9 && s.charCodeAt(i) === 60 && needsMore(s.slice(i))) return false;
      if (at("</")) {
        if (!hasEnd(">", i + 2)) return false;
        const tagStart = i;
        i += 2;
        const name = readName();
        skipWs();
        if (!at(">")) fail(`malformed </${name}>`);
        i += 1;
        const open = stack.pop()!;
        if (name !== open) {
          i = tagStart;
          fail(`<${open}> closed by </${name}>`);
        }
        if (stack.length === 0) phase = 2;
        const hushed = quiet >= 0;
        if (hushed && stack.length === quiet) quiet = -1;
        if (!hushed) yield { type: "end", name };
      } else if (at("<![CDATA[")) {
        if (!hasEnd("]]>", i + 9)) return false;
        i += 9;
        const text = until("]]>", "CDATA section");
        if (text && quiet < 0) yield { type: "text", text };
      } else if (at("<!--")) {
        if (!hasEnd("-->", i + 4)) return false;
        comment();
      } else if (at("<?")) {
        if (!hasEnd("?>", i + 2)) return false;
        processingInstruction();
      } else if (at("<!")) {
        fail(at("<!DOCTYPE") ? "DTDs are not accepted" : "unexpected markup");
      } else if (at("<")) {
        if (stack.length >= maxDepth) fail("nested too deeply");
        if (!hasTagEnd(i + 1)) return false;
        i += 1;
        const name = readName();
        // Decided up front so that a skipped element's attributes are checked but not kept.
        const hushed = quiet >= 0 || (wants !== undefined && !wants(name));
        const attrs: Array<readonly [string, string]> | undefined = hushed ? undefined : [];
        const names: string[] = [];
        let seen: Set<string> | undefined;
        let selfClosing = false;
        for (;;) {
          const before = i;
          skipWs();
          const spaced = i > before;
          if (at("/>")) {
            i += 2;
            selfClosing = true;
            break;
          }
          if (at(">")) {
            i += 1;
            break;
          }
          if (i >= s.length) fail(`<${name}> is not closed`);
          if (!spaced) fail(`expected whitespace in <${name}>`);
          const attr = readName();
          skipWs();
          if (!at("=")) fail(`attribute without a value in <${name}>`);
          i += 1;
          skipWs();
          const quote = s[i];
          if (quote !== '"' && quote !== "'") fail(`unquoted attribute in <${name}>`);
          i += 1;
          const valueStart = i;
          const close = s.indexOf(quote!, i);
          if (close < 0) fail("unterminated attribute value");
          const raw = s.slice(i, close);
          i = close + 1;
          // One look for anything that needs work; most values have none and are used as sliced.
          let special = false;
          for (let k = 0; k < raw.length; k++) {
            const c = raw.charCodeAt(k);
            if (c === 60) fail(`'<' in an attribute of <${name}>`);
            if (c === 38 || c === 9 || c === 10) special = true;
          }
          if (names.length < 8) {
            for (let k = 0; k < names.length; k++) {
              if (names[k] === attr) fail(`duplicate attribute ${attr} in <${name}>`);
            }
          } else {
            seen ??= new Set(names);
            if (seen.has(attr)) fail(`duplicate attribute ${attr} in <${name}>`);
          }
          seen?.add(attr);
          names.push(attr);
          // Literal TAB and LF become spaces; character references (&#xA;) are kept as written.
          const value = special ? decode(raw.replace(/[\t\n]/g, " "), valueStart) : raw;
          attrs?.push([attr, value]);
        }
        if (hushed && quiet < 0 && !selfClosing && unchecked) {
          skipDepth = 1;
          skipName = name;
        } else {
          if (hushed && quiet < 0 && !selfClosing) quiet = stack.length;
          if (selfClosing && stack.length === 0) phase = 2;
          else if (!selfClosing) stack.push(name);
        }
        if (!hushed) {
          yield { type: "start", name, attrs: attrs! };
          if (selfClosing) yield { type: "end", name };
        }
      } else if (i >= s.length) {
        if (!eof) return false;
        fail(`<${stack[stack.length - 1]}> is not closed`);
      } else {
        const lt = s.indexOf("<", i);
        if (lt < 0 && !eof) {
          // The text may continue. Emit what cannot change meaning; hold back a possibly split
          // `&entity;` and up to two `]` (which could begin `]]>`).
          let end = s.length;
          for (let held = 0; held < 2 && end > i && s.charCodeAt(end - 1) === 93; held++) end--;
          const amp = s.lastIndexOf("&", end - 1);
          if (amp >= i && end - amp <= 32 && s.indexOf(";", amp) < 0) end = amp;
          if (end > i) {
            const text = decodeText(s.slice(i, end), i);
            i = end;
            if (quiet < 0) yield { type: "text", text };
          }
          return false;
        }
        const end = lt < 0 ? s.length : lt;
        const text = decodeText(s.slice(i, end), i);
        i = end;
        if (quiet < 0) yield { type: "text", text };
      }
    }
  }

  return { feed, finish, run };
};

function* scan(
  input: string,
  options: ParseOptions | undefined,
  wants?: Wants,
  unchecked = false,
): Generator<Event, void, undefined> {
  const sc = createScanner(options, wants, unchecked);
  sc.feed(input);
  sc.finish();
  yield* sc.run();
}

/** Turns the scanner's throw into a final `Err` item, so streams of events are streams of Results. */
function* drain(
  it: Generator<Event, unknown, undefined>,
): Generator<Result<Event, ParseError>, boolean, undefined> {
  for (;;) {
    let next: IteratorResult<Event, unknown>;
    try {
      next = it.next();
    } catch (e) {
      yield Result.error(toParseError(e));
      return false;
    }
    if (next.done) return true;
    yield Result.ok(next.value);
  }
}

/**
 * The token stream of a document, lazily: `start`, `end` and `text` events in order. No tree is
 * built, so this is the entry point for large inputs and for scanning without allocating.
 *
 * Each item is a `Result`; after the first `Err` the iteration ends, and breaking out early
 * never reads further. Namespaces are not resolved here (use {@link parse} for that), but every
 * other well-formedness rule is enforced.
 *
 * @param v - XML text.
 * @param options - Input size and nesting limits.
 * @example
 * ```ts
 * for (const r of Xml.events("<a><b/>hi</a>")) {
 *   const e = r.getOrThrow();
 *   // start a, start b, end b, text "hi", end a
 * }
 * ```
 * @category parsing
 */
export function* events(
  v: string,
  options?: ParseOptions,
): Generator<Result<Event, ParseError>, void, undefined> {
  yield* drain(scan(v, options));
}

/**
 * Like {@link events}, for input that arrives in pieces: a file or socket stream, a `fetch`
 * body, any async iterable of chunks. Events are produced as soon as the text that completes
 * them arrives, so memory use does not grow with the document: only the token being read is
 * held, and a document of any size can be scanned in constant memory (apart from `maxInput`).
 *
 * Chunks may be `Uint8Array` (decoded as streaming UTF-8, so a character split across chunks is
 * fine; invalid UTF-8 is a {@link ParseError}) or strings. Chunk boundaries can fall anywhere,
 * including inside a tag, an entity, a CRLF or a surrogate pair, and the result is the same as
 * for the whole text. The one visible difference: a long run of text may arrive as several
 * `text` events, and an error is reported as soon as it is seen, after the events before it.
 *
 * Each item is a `Result`; after the first `Err` the iteration ends. Breaking out early closes
 * the source. `maxInput` counts every chunk.
 *
 * @param chunks - The input, as bytes or strings.
 * @param options - Input size (across all chunks) and nesting limits.
 * @example
 * ```ts
 * let count = 0;
 * const res = await fetch("https://example.com/feed.xml");
 * for await (const r of Xml.eventsAsync(res.body!)) {
 *   if (!r.ok) { console.error(r.error.message); break; }
 *   const e = r.value;
 *   if (e.type === "start" && e.name === "item") count++;
 * }
 * ```
 * @category parsing
 */
export async function* eventsAsync(
  chunks: Source<Uint8Array | string>,
  options?: ParseOptions,
): AsyncGenerator<Result<Event, ParseError>, void, undefined> {
  const buf: Event[] = [];
  for await (const failure of steps(chunks, options, undefined, false, (ev) => buf.push(ev))) {
    for (const ev of buf) yield Result.ok(ev);
    buf.length = 0;
    if (failure) {
      yield Result.error(failure);
      return;
    }
  }
}

/**
 * Drives the scanner over chunks, one synchronous pass per chunk: `handle` sees every event the
 * moment it is produced, and the generator yields once per chunk (`undefined`) or once with the
 * error that ends the document. Consumers batch their output per chunk instead of paying an
 * async iteration per event.
 */
async function* steps(
  chunks: Source<Uint8Array | string>,
  options: ParseOptions | undefined,
  wants: Wants | undefined,
  unchecked: boolean,
  handle: (ev: Event) => void,
): AsyncGenerator<ParseError | undefined, void, undefined> {
  const sc = createScanner(options, wants, unchecked);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const textOf = (chunk: Uint8Array | string): string => {
    if (typeof chunk === "string") return chunk;
    try {
      return decoder.decode(chunk, { stream: true });
    } catch {
      throw new ParseError({ message: "Invalid UTF-8" });
    }
  };
  const pump = (): ParseError | undefined => {
    try {
      for (const ev of sc.run()) handle(ev);
    } catch (e) {
      return toParseError(e);
    }
    return undefined;
  };

  for await (const chunk of chunks) {
    try {
      sc.feed(textOf(chunk));
    } catch (e) {
      yield toParseError(e);
      return;
    }
    const failure = pump();
    yield failure;
    if (failure) return;
  }

  try {
    const rest = decoder.decode(); // flush: a truncated character is an error
    if (rest) sc.feed(rest);
    sc.finish();
  } catch (e) {
    yield e instanceof TypeError ? new ParseError({ message: "Invalid UTF-8" }) : toParseError(e);
    return;
  }
  const failure = pump();
  if (failure) yield failure;
}

/**
 * Like {@link eventsAsync}, but events arrive in arrays, one per input chunk that completed any.
 * Iterating once per chunk instead of once per event is several times faster on large inputs,
 * so prefer it when you process events in a loop anyway.
 *
 * Events completed before an error are delivered first, then the final `Err`; after an `Err`
 * the iteration ends. Empty chunks and chunks that complete no token yield nothing. Breaking out
 * early closes the source. Options are those of {@link eventsAsync}.
 *
 * @param chunks - `Uint8Array` (streaming UTF-8) or string chunks, split anywhere.
 * @param options - Input size and nesting limits.
 * @example
 * ```ts
 * let count = 0;
 * for await (const r of Xml.eventChunks(["<items>", "<item/></items>"])) {
 *   if (!r.ok) { console.error(r.error.message); break; }
 *   for (const e of r.value) if (e.type === "start") count++;
 * }
 * ```
 * @category parsing
 */
export async function* eventChunks(
  chunks: Source<Uint8Array | string>,
  options?: ParseOptions,
): AsyncGenerator<Result<ReadonlyArray<Event>, ParseError>, void, undefined> {
  let buf: Event[] = [];
  for await (const failure of steps(chunks, options, undefined, false, (ev) => buf.push(ev))) {
    if (buf.length > 0) {
      const out = buf;
      buf = [];
      yield Result.ok(out);
    }
    if (failure) {
      yield Result.error(failure);
      return;
    }
  }
}

// ----------------------------------------------------------------------------
// Tree
// ----------------------------------------------------------------------------

/**
 * A child of an {@link Element}: another element, or a run of text.
 *
 * @category types
 */
export type Node = Element | string;

/** Namespace declarations in scope, prefix → URI. */
type Scope = ReadonlyMap<string, string>;

/**
 * An XML element: a name, attributes in source order, and children.
 *
 * Elements are built with the chainable mutators (`attr`, `add`, `addText`...), or produced by
 * {@link parse}. Reading methods look names up by *local* name, so they do not depend on the
 * prefix a document happens to use; check {@link Element.uri} when the namespace matters.
 *
 * @example
 * ```ts
 * const e = new Xml.Element("p:order")
 *   .attr("xmlns:p", "urn:p")
 *   .attr("id", "7")
 *   .add(Xml.Element.leaf("p:total", "9.50"));
 * e.canonical().getOrThrow();
 * // '<p:order xmlns:p="urn:p" id="7"><p:total>9.50</p:total></p:order>'
 * ```
 *
 * @category types
 */
export class Element {
  /** The qualified name as written: `local` or `prefix:local`. */
  readonly name: string;
  /** Attributes as `[name, value]` in source order, including `xmlns` declarations. */
  readonly attrs: [string, string][] = [];
  /** Child nodes in document order: elements and text. Adjacent text is merged by `parse`. */
  readonly children: Node[] = [];
  /** The resolved namespace URI. Set by `parse`; `undefined` for built elements and no namespace. */
  readonly uri: string | undefined;

  /**
   * @param name - The qualified name, `local` or `prefix:local`. Validated when written, not here.
   * @param uri - The resolved namespace URI. Set by {@link parse}; rarely needed when building.
   */
  constructor(name: string, uri?: string) {
    this.name = name;
    this.uri = uri;
  }

  /**
   * Create an element with a single text child: `<name>text</name>`.
   *
   * @param name - The qualified name.
   * @param text - The text content (escaped when written).
   * @example
   * ```ts
   * Xml.Element.leaf("total", "9.50").canonical().getOrThrow(); // "<total>9.50</total>"
   * ```
   * @category construction
   */
  static leaf(name: string, text: string): Element {
    return new Element(name).addText(text);
  }

  /** The namespace prefix of {@link Element.name}, or `undefined` if it has none. */
  get prefix(): string | undefined {
    const colon = this.name.indexOf(":");
    return colon < 0 ? undefined : this.name.slice(0, colon);
  }

  /** The local part of {@link Element.name}, without any prefix. */
  get local(): string {
    return this.name.slice(this.name.indexOf(":") + 1);
  }

  // -- building (mutating, chainable) ---------------------------------------

  /**
   * Copy the entire subtree so edits to the copy leave the original unchanged.
   *
   * @category construction
   */
  clone(): Element {
    const copy = new Element(this.name, this.uri);
    for (const [n, v] of this.attrs) copy.attrs.push([n, v]);
    for (const c of this.children) copy.children.push(typeof c === "string" ? c : c.clone());
    return copy;
  }

  /**
   * Set an attribute, replacing any existing one with the same name. Use `xmlns:prefix` to declare
   * a namespace. Serialization sorts attributes, so order of calls does not matter.
   *
   * @param name - The attribute name.
   * @param value - The value (escaped when written).
   * @category updates
   */
  attr(name: string, value: string): this {
    const slot = this.attrs.find(([n]) => n === name);
    if (slot) slot[1] = value;
    else this.attrs.push([name, value]);
    return this;
  }

  /**
   * Append a child element.
   *
   * @param child - The element to append.
   * @category updates
   */
  add(child: Element): this {
    this.children.push(child);
    return this;
  }

  /**
   * Append a child element only when there is one; for optional fields.
   *
   * @param child - The element, or `null`/`undefined` to do nothing.
   * @category updates
   */
  addOpt(child: Element | null | undefined): this {
    return child ? this.add(child) : this;
  }

  /**
   * Append a text child.
   *
   * @param text - The text (escaped when written).
   * @category updates
   */
  addText(text: string): this {
    this.children.push(text);
    return this;
  }

  /**
   * Insert a child element at `index` among all child nodes, text included.
   *
   * @param index - Position in {@link Element.children}.
   * @param child - The element to insert.
   * @category updates
   */
  insert(index: number, child: Element): this {
    this.children.splice(index, 0, child);
    return this;
  }

  // -- reading ---------------------------------------------------------------

  /**
   * The value of an attribute by its full name, as written (`xml:lang`, `xmlns:p`...).
   *
   * @param name - The attribute name.
   * @returns The value, or `undefined` if absent.
   * @category reading
   */
  getAttr(name: string): string | undefined {
    return this.attrs.find(([n]) => n === name)?.[1];
  }

  /**
   * The `[prefix, uri]` namespace declarations this element makes itself (`xmlns:p="..."`).
   * Inherited declarations are not included, and the default namespace is exposed as {@link Element.uri}.
   *
   * @category reading
   */
  namespaceDecls(): [string, string][] {
    return this.attrs.filter(([n]) => n.startsWith("xmlns:")).map(([n, v]) => [n.slice(6), v]);
  }

  /**
   * The child elements, text skipped.
   *
   * @category reading
   */
  elements(): Element[] {
    return this.children.filter((c): c is Element => typeof c !== "string");
  }

  /**
   * The first child element with this local name (any prefix, any namespace).
   *
   * @param local - The local name.
   * @returns The element, or `undefined`.
   * @category reading
   */
  get(local: string): Element | undefined {
    return this.elements().find((c) => c.local === local);
  }

  /**
   * Every child element with this local name, in document order.
   *
   * @param local - The local name.
   * @category reading
   */
  getAll(local: string): Element[] {
    return this.elements().filter((c) => c.local === local);
  }

  /**
   * The first descendant with this local name, depth first, not counting `this`.
   *
   * @param local - The local name.
   * @returns The element, or `undefined`.
   * @category reading
   */
  find(local: string): Element | undefined {
    for (const c of this.elements()) {
      if (c.local === local) return c;
      const found = c.find(local);
      if (found) return found;
    }
    return undefined;
  }

  /**
   * The direct text of this element, joined, with entities decoded and whitespace untouched.
   * Text inside child elements is not included.
   *
   * @category reading
   */
  text(): string {
    let out = "";
    for (const c of this.children) if (typeof c === "string") out += c;
    return out;
  }

  /**
   * {@link Element.text} with surrounding whitespace trimmed.
   *
   * @category reading
   */
  value(): string {
    return this.text().trim();
  }

  /**
   * The trimmed text of a child, for optional or formatted fields.
   *
   * @param local - The child's local name.
   * @returns The text, or `undefined` when the child is missing or empty.
   * @example
   * ```ts
   * const doc = Xml.parse("<order><total> 9.50 </total></order>").getOrThrow();
   * doc.getValue("total"); // "9.50"
   * ```
   * @category reading
   */
  getValue(local: string): string | undefined {
    const v = this.get(local)?.value();
    return v ? v : undefined;
  }

  // -- writing ---------------------------------------------------------------

  /**
   * The Canonical XML 1.0 form of this element as a document root.
   *
   * @returns `Ok` with the canonical text, or `Err` with a {@link WriteError} (invalid name or
   *   character, default namespace, prefixed attribute).
   * @example
   * ```ts
   * new Xml.Element("a").attr("x", "1").addText("<&>").canonical().getOrThrow();
   * // '<a x="1">&lt;&amp;&gt;</a>'
   * ```
   * @category writing
   */
  canonical(): Result<string, WriteError> {
    return this.canonicalIn([]);
  }

  /**
   * The canonical form of this element as it appears *inside* a document, where `inScope` are the
   * `[prefix, uri]` namespace declarations its ancestors make. Inclusive C14N renders all of them
   * on the apex, so a verifier digesting this node in place sees exactly these bytes.
   *
   * @param inScope - Namespace declarations from ancestors outside this subtree.
   * @returns `Ok` with the canonical text, or `Err` with a {@link WriteError}.
   * @example
   * ```ts
   * new Xml.Element("p:b").canonicalIn([["p", "urn:p"]]).getOrThrow();
   * // '<p:b xmlns:p="urn:p"></p:b>'
   * ```
   * @category writing
   */
  canonicalIn(inScope: readonly (readonly [string, string])[]): Result<string, WriteError> {
    return Result.try(() => {
      const out: string[] = [];
      this.write(out, new Map(inScope.map(([p, u]) => [p, u])), new Map());
      return out.join("");
    }, (e) => (e instanceof WriteError ? e : new WriteError({ message: String(e) })));
  }

  /** `inherited`: every namespace in scope from ancestors. `rendered`: those already written on an output ancestor. */
  private write(out: string[], inherited: Scope, rendered: Scope): void {
    if (!QNAME.test(this.name)) throw invalidName("element name", this.name);
    const declared = new Map(inherited);
    const attrs: [string, string][] = [];
    for (const [name, value] of this.attrs) {
      if (!QNAME.test(name)) throw invalidName("attribute name", name);
      if (name.startsWith("xmlns:")) declared.set(name.slice(6), value);
      else if (name === "xmlns" || name.includes(":"))
        throw new WriteError({ message: `attribute ${name} is not supported` });
      else attrs.push([name, value]);
    }
    attrs.sort(([a], [b]) => compareCodeUnits(a, b));

    const renderedHere = new Map(rendered);
    out.push("<", this.name);
    for (const prefix of [...declared.keys()].sort(compareCodeUnits)) {
      if (!NCNAME.test(prefix)) throw invalidName("namespace prefix", prefix);
      const uri = declared.get(prefix)!;
      if (rendered.get(prefix) !== uri) {
        out.push(" xmlns:", prefix, '="', escapeAttr(uri), '"');
        renderedHere.set(prefix, uri);
      }
    }
    for (const [name, value] of attrs) out.push(" ", name, '="', escapeAttr(value), '"');
    out.push(">");

    for (const child of this.children) {
      if (typeof child === "string") out.push(escapeText(child));
      else child.write(out, declared, renderedHere);
    }
    out.push("</", this.name, ">");
  }
}

/** Names come from callers, so the error quotes them escaped and cut short. */
function invalidName(what: string, name: string): WriteError {
  const shown = name.length > 40 ? `${name.slice(0, 40)}…` : name;
  return new WriteError({ message: `invalid ${what} ${JSON.stringify(shown)}` });
}

// C14N orders by UTF-16 code units for names.
const compareCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function checkChars(s: string): void {
  const bad = INVALID_CHAR.exec(s);
  if (bad) {
    const cp = bad[0].codePointAt(0)!;
    throw new WriteError({
      message: `character U+${cp.toString(16).toUpperCase().padStart(4, "0")} is not allowed in XML`,
    });
  }
}

function escapeText(s: string) {
  checkChars(s);
  return s.replace(/[&<>\r]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\r": "&#xD;" })[c]!);
}

function escapeAttr(s: string) {
  checkChars(s);
  return s.replace(
    /[&<"\t\n\r]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", '"': "&quot;", "\t": "&#x9;", "\n": "&#xA;", "\r": "&#xD;" })[c]!,
  );
}

// ----------------------------------------------------------------------------
// parse
// ----------------------------------------------------------------------------

const nsError = (message: string) => new ParseError({ message });

/**
 * The namespace scope a start tag opens, and the URI of its element. Throws a `ParseError` for
 * undeclared prefixes and for invalid `xmlns` declarations.
 */
function resolveStart(
  parent: Scope,
  name: string,
  attrs: ReadonlyArray<readonly [string, string]>,
): { scope: Scope; uri: string | undefined } {
  let scope = parent;
  let changed: Map<string, string> | undefined;
  for (const [n, v] of attrs) {
    if (n !== "xmlns" && !n.startsWith("xmlns:")) continue;
    changed ??= new Map(scope);
    if (n === "xmlns") {
      if (v === XML_NS || v === XMLNS_NS) throw nsError(`namespace ${v} cannot be the default namespace`);
      changed.set("", v);
    } else {
      const p = n.slice(6);
      if (p === "xmlns") throw nsError("the xmlns prefix cannot be declared");
      if (p === "xml" ? v !== XML_NS : v === XML_NS || v === XMLNS_NS)
        throw nsError(`invalid declaration of the ${p} prefix`);
      if (v === "") throw nsError(`namespace prefix ${p} cannot be undeclared`);
      changed.set(p, v);
    }
  }
  if (changed) scope = changed;

  const colon = name.indexOf(":");
  let uri: string | undefined;
  if (colon >= 0) {
    const prefix = name.slice(0, colon);
    if (prefix === "xmlns") throw nsError(`element ${name} uses the reserved xmlns prefix`);
    uri = scope.get(prefix);
    if (uri === undefined) throw nsError(`undeclared namespace prefix ${prefix} in <${name}>`);
  } else {
    uri = scope.get("") || undefined;
  }
  for (const [n] of attrs) {
    const c = n.indexOf(":");
    if (c < 0 || n.startsWith("xmlns:")) continue;
    const prefix = n.slice(0, c);
    if (!scope.has(prefix)) throw nsError(`undeclared namespace prefix ${prefix} in attribute ${n}`);
  }
  return { scope, uri };
}

/** Builds the tree from the token stream and resolves namespaces. */
function build(tokens: Iterable<Event>): Element {
  const open: Element[] = [];
  const scopes: Scope[] = [new Map([["xml", XML_NS]])];
  let root: Element | undefined;

  for (const ev of tokens) {
    if (ev.type === "start") {
      const { scope, uri } = resolveStart(scopes[scopes.length - 1]!, ev.name, ev.attrs);

      const el = new Element(ev.name, uri);
      for (const [n, v] of ev.attrs) el.attrs.push([n, v]);
      const parent = open[open.length - 1];
      if (parent) parent.children.push(el);
      else root = el;
      open.push(el);
      scopes.push(scope);
    } else if (ev.type === "text") {
      const children = open[open.length - 1]!.children;
      const last = children.length - 1;
      if (last >= 0 && typeof children[last] === "string") children[last] += ev.text;
      else children.push(ev.text);
    } else {
      open.pop();
      scopes.pop();
    }
  }
  return root!;
}

/**
 * Parse a document into a tree. Strict: anything not well-formed is a {@link ParseError}, as are
 * undeclared namespace prefixes. DTDs are refused. Namespaces are resolved into
 * {@link Element.uri}. Comments and processing instructions are dropped; CDATA becomes text.
 *
 * @param v - XML text. A leading BOM is ignored.
 * @param options - Input size (default 16 MiB) and nesting (default 256) limits.
 * @returns The root element or a {@link ParseError} for malformed XML or exceeded limits.
 *   Syntax errors include `line` and `column` when available.
 * @example
 * ```ts
 * Xml.parse("<a><b>1</b></a>").getOrThrow().get("b")!.value(); // "1"
 * Xml.parse("<a><b></a>"); // Err(ParseError { message: "<b> closed by </a>", line: 1, column: 7 })
 * ```
 * @category parsing
 */
export const parse = (v: string, options?: ParseOptions): Result<Element, ParseError> =>
  Result.try(() => build(scan(v, options)), (e) => (e instanceof ParseError ? e : new ParseError({ message: String(e) })));

// ----------------------------------------------------------------------------
// elements
// ----------------------------------------------------------------------------

/**
 * Limits for {@link elements}: the scanner's, plus a cap on one collected element.
 * @category configuration
 */
export interface ElementsOptions extends ParseOptions {
  /**
   * The most one collected element may hold, counted in UTF-16 code units of its names,
   * attribute names and values, and text. Default 16 MiB; `Infinity` disables the limit. The
   * count is characters, not memory: many tiny children cost more than their size, so use a
   * lower limit for untrusted input.
   */
  readonly maxElementSize?: number;
}

interface Segment {
  /** `undefined` matches any local name. */
  readonly local: string | undefined;
  /** `undefined` matches any namespace (or none); `""` matches only no namespace. */
  readonly uri: string | undefined;
}

const parseSegment = (v: string): Segment => {
  const clark = /^\{([^}]*)\}(.+)$/.exec(v);
  const uri = clark ? (clark[1] === "*" ? undefined : clark[1]) : undefined;
  const local = clark ? clark[2]! : v;
  return { local: local === "*" ? undefined : local, uri };
};

const matches = (seg: Segment, name: string, uri: string | undefined): boolean =>
  (seg.local === undefined || seg.local === name.slice(name.indexOf(":") + 1)) &&
  (seg.uri === undefined || seg.uri === (uri ?? ""));

/**
 * Collects the elements at a path into trees, one at a time, from a stream of chunks. Use it for
 * large documents made of repeated records (feeds, exports, batches of invoices): memory holds
 * one record, not the document, and everything outside the matched elements is skipped without
 * building anything.
 *
 * `path` lists element names from the root: `["lote", "factura"]` yields every `factura` that is
 * a child of the root `lote`. Each segment matches by *local* name, whatever prefix the document
 * uses, and `"*"` matches any name. `{uri}local` also requires that namespace, `{}local` requires
 * none, and `{*}local` accepts any. An element nested inside a match is part of that match's
 * tree, never emitted separately. A path that does not start at the root matches nothing.
 *
 * Each matched element is emitted when its end tag arrives, with namespaces resolved
 * ({@link Element.uri}) as {@link parse} does, including declarations on ancestors outside the
 * matched tree. The whole document is still checked: a well-formedness or namespace error
 * anywhere, even in skipped parts, ends the stream with an `Err` after the elements before it.
 *
 * Each item is a `Result`; after the first `Err` the iteration ends. Breaking out early closes
 * the source.
 *
 * @param chunks - `Uint8Array` (streaming UTF-8) or string chunks, split anywhere.
 * @param path - Element names from the root. An empty path yields a `ParseError`.
 * @param options - Scanner limits, and `maxElementSize`.
 * @example
 * ```ts
 * const body = ['<lote><factura id="42"/></lote>'];
 * for await (const r of Xml.elements(body, ["lote", "factura"])) {
 *   if (r.ok) console.log(r.value.getAttr("id")); // "42"
 *   else console.error(r.error.message);
 * }
 * ```
 * @category parsing
 */
export async function* elements(
  chunks: Source<Uint8Array | string>,
  path: ReadonlyArray<string>,
  options?: ElementsOptions,
): AsyncGenerator<Result<Element, ParseError>, void, undefined> {
  if (path.length === 0) {
    yield Result.error(new ParseError({ message: "Xml.elements: path must not be empty" }));
    return;
  }
  const segments = path.map(parseSegment);
  const maxSize = options?.maxElementSize ?? 16 * 1024 * 1024;

  const scopes: Scope[] = [new Map([["xml", XML_NS]])];
  const open: Element[] = []; // the element being collected and its open descendants
  const done: Element[] = []; // completed records, handed out after each chunk
  let matched = 0; // open ancestors, from the root, that match the path
  let size = 0;

  const handle = (ev: Event): void => {
    if (ev.type === "start") {
      const { scope, uri } = resolveStart(scopes[scopes.length - 1]!, ev.name, ev.attrs);
      const depth = scopes.length - 1;
      scopes.push(scope);
      const collecting = open.length > 0;
      if (collecting || (matched === depth && matches(segments[depth]!, ev.name, uri))) {
        const el = new Element(ev.name, uri);
        for (const [n, v] of ev.attrs) el.attrs.push([n, v]);
        if (collecting) open[open.length - 1]!.children.push(el);
        else {
          matched++;
          if (matched < segments.length) return; // an ancestor of the records: only track depth
          size = 0;
        }
        open.push(el);
        size += ev.name.length;
        for (const [n, v] of ev.attrs) size += n.length + v.length;
      }
    } else if (ev.type === "text") {
      const el = open[open.length - 1];
      if (el) {
        size += ev.text.length;
        const last = el.children.length - 1;
        if (last >= 0 && typeof el.children[last] === "string") el.children[last] += ev.text;
        else el.children.push(ev.text);
      }
    } else {
      scopes.pop();
      const finished = open.pop();
      if (finished && open.length === 0) {
        matched = segments.length - 1;
        done.push(finished);
      } else if (!finished && matched > 0 && matched === scopes.length) {
        matched--; // closing an ancestor of the records
      }
    }
    if (size > maxSize) throw new ParseError({ message: "element too large" });
  };

  for await (const failure of steps(chunks, options, undefined, false, handle)) {
    for (const el of done) yield Result.ok(el);
    done.length = 0;
    if (failure) {
      yield Result.error(failure);
      return;
    }
  }
}

// ----------------------------------------------------------------------------
// decode: XML straight into a validated value, guided by the schema's own shape
// ----------------------------------------------------------------------------

/**
 * A JSON Schema document (any draft); only the parts {@link decode} reads are used.
 * @category types
 */
export type JsonSchema = { readonly [key: string]: unknown };

/** What a schema node means for XML: a text leaf, an object, or a repeated element. */
type Plan =
  | { k: "str" | "num" | "int" | "bool" }
  | { k: "obj"; props: Map<string, Plan>; arrays: string[] }
  | { k: "arr"; item: Plan };

const isRecord = (v: unknown): v is JsonSchema => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads a JSON Schema into a {@link Plan}. `$ref`s resolve within the document; cycles are fine. */
function compileShape(root: JsonSchema): Plan {
  const memo = new Map<JsonSchema, Plan>();
  const lookup = (ref: string): JsonSchema => {
    if (!ref.startsWith("#/")) throw new ShapeError({ message: `unsupported $ref ${ref}` });
    let cur: unknown = root;
    for (const part of ref.slice(2).split("/")) {
      cur = isRecord(cur) ? cur[part.replaceAll("~1", "/").replaceAll("~0", "~")] : undefined;
    }
    if (!isRecord(cur)) throw new ShapeError({ message: `unresolved $ref ${ref}` });
    return cur;
  };
  const go = (node: JsonSchema, at: string): Plan => {
    if (typeof node.$ref === "string") return go(lookup(node.$ref), at);
    const hit = memo.get(node);
    if (hit) return hit;
    // `T | null` and `T | undefined` unions: read the single non-null member.
    for (const key of ["anyOf", "oneOf"] as const) {
      const alts = node[key];
      if (Array.isArray(alts)) {
        const real = alts.filter((a) => !(isRecord(a) && a.type === "null"));
        if (real.length === 1 && isRecord(real[0])) return go(real[0], at);
        throw new ShapeError({ message: `${at || "root"}: a choice between several shapes cannot be decoded from XML` });
      }
    }
    let type = node.type;
    if (Array.isArray(type)) type = type.find((t) => t !== "null");
    if (type === "array") {
      const arr: Plan = { k: "arr", item: undefined as unknown as Plan };
      memo.set(node, arr);
      arr.item = isRecord(node.items) ? go(node.items, `${at}[]`) : { k: "str" };
      return arr;
    }
    if (type === "object" || (type === undefined && isRecord(node.properties))) {
      const obj: Plan = { k: "obj", props: new Map(), arrays: [] };
      memo.set(node, obj);
      const props = isRecord(node.properties) ? node.properties : {};
      for (const [key, sub] of Object.entries(props)) {
        if (!isRecord(sub)) continue;
        const shape = go(sub, at ? `${at}.${key}` : key);
        obj.props.set(key, shape);
        if (shape.k === "arr") obj.arrays.push(key);
      }
      return obj;
    }
    const leaf: Plan = { k: type === "number" ? "num" : type === "integer" ? "int" : type === "boolean" ? "bool" : "str" };
    memo.set(node, leaf);
    return leaf;
  };
  const shape = go(root, "");
  if (shape.k === "arr") throw new ShapeError({ message: "the root must be an object or a single value, not an array" });
  return shape;
}

/** The JSON Schema for what the schema accepts as input, or a `ShapeError` saying how to supply one. */
function planOf(schema: StandardSchemaV1, given: JsonSchema | undefined): Plan {
  if (given) return compileShape(given);
  const std = schema["~standard"] as { jsonSchema?: { input?: (o: { target: string }) => unknown } };
  let json: unknown;
  try {
    json = std.jsonSchema?.input?.({ target: "draft-2020-12" });
  } catch (e) {
    throw new ShapeError({ message: `the schema cannot describe its input as JSON Schema: ${String(e)}`, reason: "unavailable" });
  }
  if (!isRecord(json)) {
    throw new ShapeError({
      message: "the schema does not expose JSON Schema (~standard.jsonSchema); pass its JSON Schema as the `json` option",
      reason: "unavailable",
    });
  }
  return compileShape(json);
}

const coerce = (shape: Plan, text: string): unknown => {
  if (shape.k === "str" || shape.k === "obj" || shape.k === "arr") return text;
  if (shape.k === "bool") return text === "true" || text === "1" ? true : text === "false" || text === "0" ? false : text;
  const t = text.trim();
  if (t === "") return text;
  const n = Number(t);
  return Number.isFinite(n) ? n : text; // the schema then reports it as not a number
};

interface DecodeFrame {
  readonly shape: Plan;
  /** The property of the parent this element fills. */
  readonly key: string;
  readonly obj: Record<string, unknown> | undefined;
  text: string;
}

/**
 * Builds the value an element tree would map to, straight from tokens, with no tree in between.
 * Elements the shape does not mention are skipped; only the mentioned parts are materialised.
 */
class Builder {
  private readonly stack: DecodeFrame[] = [];
  private skip = 0;
  result: unknown;
  private readonly root: Plan;
  constructor(root: Plan) {
    this.root = root;
  }

  private open(shape: Plan, key: string, attrs: ReadonlyArray<readonly [string, string]>): void {
    let obj: Record<string, unknown> | undefined;
    if (shape.k === "obj") {
      obj = {};
      for (const a of shape.arrays) obj[a] = [];
      for (const [n, v] of attrs) {
        const prop = shape.props.get(`@${n.slice(n.indexOf(":") + 1)}`);
        if (prop && n !== "xmlns" && !n.startsWith("xmlns:")) obj[`@${n.slice(n.indexOf(":") + 1)}`] = coerce(prop, v);
      }
    }
    this.stack.push({ shape, key, obj, text: "" });
  }

  /** Whether the element about to start is read by the shape. Asked by the scanner. */
  wants = (name: string): boolean => {
    const top = this.stack[this.stack.length - 1];
    if (!top) return true;
    return top.shape.k === "obj" && top.shape.props.has(name.slice(name.indexOf(":") + 1));
  };

  push(ev: Event): void {
    if (ev.type === "start") {
      if (this.skip > 0) return void this.skip++;
      const top = this.stack[this.stack.length - 1];
      if (!top) return this.open(this.root, "", ev.attrs);
      if (top.shape.k !== "obj") return void this.skip++;
      const key = ev.name.slice(ev.name.indexOf(":") + 1);
      const prop = top.shape.props.get(key);
      if (!prop) return void this.skip++;
      this.open(prop.k === "arr" ? prop.item : prop, key, ev.attrs);
    } else if (ev.type === "text") {
      if (this.skip > 0) return;
      const top = this.stack[this.stack.length - 1];
      if (top && (top.shape.k !== "obj" || top.shape.props.has("#text"))) top.text += ev.text;
    } else {
      if (this.skip > 0) return void this.skip--;
      const done = this.stack.pop()!;
      let value: unknown;
      if (done.shape.k === "obj") {
        value = done.obj;
        const textProp = done.shape.props.get("#text");
        if (textProp && done.text !== "") done.obj!["#text"] = coerce(textProp, done.text);
      } else {
        value = coerce(done.shape, done.text);
      }
      const parent = this.stack[this.stack.length - 1];
      if (!parent) this.result = value;
      else if (parent.shape.k === "obj") {
        if (parent.shape.props.get(done.key)?.k === "arr") (parent.obj![done.key] as unknown[]).push(value);
        else parent.obj![done.key] = value;
      }
    }
  }
}

/**
 * Options for decoding with a {@link Shape}: the scanner's limits, and how much to check.
 * @category configuration
 */
export interface DecodeOptions extends ParseOptions {
  /**
   * `"all"` (default) checks the whole document for well-formedness, including the parts the
   * schema does not read. `"mapped"` checks only what the schema reads, and steps over the
   * rest by counting tags: much faster when most of the document is ignored, but malformed
   * XML inside ignored elements goes undetected (mismatched or misnamed tags, bad entities
   * or attributes, duplicate attributes, nesting depth). Every character is still checked, as
   * are the ignored element's own start tag and the end of the document, and an element that
   * is never closed is still an error. Use it for input you trust to be well-formed, such as
   * documents your own system produced.
   */
  readonly check?: "all" | "mapped";
  /** Names that are always arrays when the schema's structure is read generically; see {@link toValue}. */
  readonly arrays?: ReadonlyArray<string>;
}

/**
 * Options for {@link shape}.
 * @category configuration
 */
export interface ShapeOptions {
  /**
   * The schema's input as a JSON Schema, for libraries that do not expose one themselves (for
   * example `toJsonSchema(schema)` from `@valibot/to-json-schema`). Takes precedence.
   */
  readonly json?: JsonSchema;
}

/**
 * A schema compiled for XML: the mapping from elements and attributes to the schema's fields,
 * built once and reused for every document. Make one with {@link shape}.
 *
 * @category decoding
 */
export class Shape<S extends StandardSchemaV1 = StandardSchemaV1> {
  /** The schema that validates every decoded value. */
  readonly schema: S;
  readonly #plan: Plan;

  /** @internal Use {@link shape}. */
  constructor(schema: S, plan: Plan) {
    this.schema = schema;
    this.#plan = plan;
  }

  /**
   * Decode XML text into a validated value, reading only what the schema describes. See
   * {@link decode} for the mapping rules and what the speed costs.
   *
   * @param v - XML text.
   * @param options - Input size and nesting limits.
   * @returns `Ok` with the schema's output, or `Err` with a {@link ParseError} (not well-formed)
   *   or `SchemaError` (value rejected). A promise returns `AsyncSchemaError`; a thrown validator
   *   returns `ValidatorError`.
   * @example
   * ```ts
   * import { z } from "zod";
   *
   * const Invoice = Xml.shape(z.object({ total: z.number() })).getOrThrow();
   * Invoice.decode("<i><total>9</total></i>").getOrThrow(); // { total: 9 }
   * ```
   * @category decoding
   */
  decode(
    v: string,
    options?: DecodeOptions,
  ): Result<StandardSchemaV1.InferOutput<S>, ParseError | Schema.SchemaError | Schema.AsyncSchemaError | Schema.ValidatorError> {
    const b = new Builder(this.#plan);
    try {
      // The raw scanner, not `events`: no `Result` allocated per token, and a throw is the error.
      for (const ev of scan(v, options, b.wants, options?.check === "mapped")) b.push(ev);
    } catch (e) {
      return Result.error(toParseError(e));
    }
    return Schema.parse(this.schema, b.result);
  }

  /**
   * Decode chunks with the compiled mapping and await validation.
   *
   * @param chunks - `Uint8Array` or string chunks, split anywhere.
   * @param options - Input size and nesting limits.
   * @returns The validated value, `ParseError` for invalid input, `SchemaError` for reported
   *   issues or `ValidatorError` if validation throws or rejects.
   * @example
   * ```ts
   * import { z } from "zod";
   *
   * const Invoice = Xml.shape(z.object({ total: z.number() })).getOrThrow();
   * const r = await Invoice.decodeAsync(["<i><total>9", "</total></i>"]);
   * if (r.ok) console.log(r.value.total); // 9
   * ```
   * @category decoding
   */
  decodeAsync(
    chunks: Source<Uint8Array | string>,
    options?: DecodeOptions,
  ): AsyncResult<StandardSchemaV1.InferOutput<S>, ParseError | Schema.SchemaError | Schema.ValidatorError>;
  decodeAsync(
    chunks: Source<Uint8Array | string>,
    options?: DecodeOptions,
  ): AsyncResult<unknown, ParseError | Schema.SchemaError | Schema.ValidatorError> {
    return Result.fromAsync(async () => {
      const b = new Builder(this.#plan);
      for await (const failure of steps(chunks, options, b.wants, options?.check === "mapped", (ev) => b.push(ev))) {
        if (failure) return Result.error(failure);
      }
      const schema: StandardSchemaV1 = this.schema;
      return Schema.parseAsync(schema, b.result);
    });
  }
}

const cache = new WeakMap<object, Shape>();

/**
 * Compile a schema into a reusable XML {@link Shape}. The schema's own structure drives
 * decoding: its JSON Schema (`~standard.jsonSchema`, which Zod provides, or `options.json`)
 * says which elements matter, which repeat, and which are numbers or booleans. Compile once,
 * at module load, and decode many documents.
 *
 * @param schema - Any Standard Schema. Zod works as is; others need `options.json`.
 * @param options - An explicit JSON Schema.
 * @returns `Ok` with the shape, or `Err` with a {@link ShapeError} when the structure cannot be
 *   read or is not something XML can be decoded into (a choice between shapes, a root array).
 * @example
 * ```ts
 * import { z } from "zod";
 *
 * const Invoice = Xml.shape(z.object({ "@id": z.coerce.number(), total: z.number() })).getOrThrow();
 * Invoice.decode(`<i id="7"><total>9.5</total></i>`).getOrThrow(); // { "@id": 7, total: 9.5 }
 * ```
 * @category decoding
 */
export function shape<S extends StandardSchemaV1>(schema: S, options?: ShapeOptions): Result<Shape<S>, ShapeError> {
  if (!options?.json) {
    const hit = cache.get(schema);
    if (hit) return Result.ok(hit as Shape<S>);
  }
  try {
    const out = new Shape(schema, planOf(schema, options?.json));
    if (!options?.json) cache.set(schema, out as Shape);
    return Result.ok(out);
  } catch (e) {
    return Result.error(e instanceof ShapeError ? e : new ShapeError({ message: String(e) }));
  }
}

/**
 * Decode XML into a validated value, reading only what the schema describes: {@link shape} and
 * `Shape.decode` in one call. The compiled shape is cached per schema, so calling this in a loop
 * compiles once; use {@link shape} directly to handle a {@link ShapeError} at startup.
 *
 * Tokens are mapped to the value directly, with no tree, and everything the schema does not
 * mention is skipped. The finished value is then validated by the schema itself, so the result
 * is as trustworthy as any `Schema.parse`.
 *
 * **Mapping**
 * - An object property is a child element, matched by local name. Prefix `@` to read an
 *   attribute (`"@id"`), and use `"#text"` for the text of an element that also has children or
 *   attributes.
 * - An array property collects every child element of that name, in order. A single element
 *   still gives a one-item array; a missing one gives `[]`.
 * - Leaves read as text. Where the schema asks for a number, integer or boolean the text is
 *   converted first (`"10.50"` → `10.5`, `"true"`/`"1"` → `true`); text that does not convert is
 *   left as is, so the schema reports it.
 * - A repeated element for a non-array property keeps the last one.
 *
 * **Without a readable shape.** A schema that exposes no JSON Schema (Valibot, for one, unless you
 * pass `json`) is decoded generically: {@link toValue} turns the document into a plain value,
 * which the schema then validates. Repeated elements become arrays and a single one stays a
 * value, so list the names that must always be arrays in `arrays`, and make the schema accept
 * text where it wants numbers (`z.coerce.number()`, `v.pipe(v.string(), v.toNumber())`).
 *
 * **What the speed costs.** By default the scanner checks the whole document. With a compiled
 * shape, `check: "mapped"` skips some checks in unmapped content. Namespaces are neither
 * resolved nor checked (undeclared prefixes are accepted, and matching ignores the
 * prefix), and comments and processing instructions are dropped. Use {@link parse} when you need
 * either.
 *
 * @param schema - Any Standard Schema; see {@link shape}.
 * @param v - XML text.
 * @param options - Input size and nesting limits, `check` (see {@link DecodeOptions}), and `json` (see {@link ShapeOptions}).
 * @returns The validated value, {@link ParseError} for invalid XML, {@link ShapeError} for an
 *   unsupported mapping, `SchemaError` for reported issues, `AsyncSchemaError` for a promise,
 *   or `ValidatorError` if validation throws.
 * @example
 * ```ts
 * import { z } from "zod";
 *
 * const Invoice = z.object({
 *   "@id": z.coerce.number(),
 *   total: z.number(),
 *   line: z.array(z.object({ sku: z.string() })),
 * });
 * Xml.decode(Invoice, `<i id="7"><total>9.5</total><line><sku>A</sku></line><note>x</note></i>`).getOrThrow();
 * // { "@id": 7, total: 9.5, line: [{ sku: "A" }] }
 * ```
 * @category decoding
 */
export function decode<S extends StandardSchemaV1>(
  schema: S,
  v: string,
  options?: DecodeOptions & ShapeOptions,
): Result<StandardSchemaV1.InferOutput<S>, ParseError | ShapeError | Schema.SchemaError | Schema.AsyncSchemaError | Schema.ValidatorError> {
  const s = shape(schema, options);
  if (!s.ok) {
    if (s.error.reason !== "unavailable") return Result.error(s.error);
    const value = toValue(v, options);
    return value.ok ? Schema.parse(schema, value.value) : value;
  }
  return s.value.decode(v, options);
}

/**
 * Decode chunks and await validation.
 *
 * @param schema - Any Standard Schema.
 * @param chunks - `Uint8Array` or string chunks, split anywhere.
 * @param options - Input size and nesting limits, and `json`.
 * @returns The validated value, `ParseError` for invalid input, {@link ShapeError} for an unsupported
 *   mapping, `SchemaError` for reported issues or `ValidatorError` if validation throws or rejects.
 * @example
 * ```ts
 * import { z } from "zod";
 *
 * const Invoice = z.object({ total: z.number() });
 * const r = await Xml.decodeAsync(Invoice, ["<i><total>9", "</total></i>"]);
 * if (r.ok) console.log(r.value.total); // 9
 * ```
 * @category decoding
 */
export function decodeAsync<S extends StandardSchemaV1>(
  schema: S,
  chunks: Source<Uint8Array | string>,
  options?: DecodeOptions & ShapeOptions,
): AsyncResult<StandardSchemaV1.InferOutput<S>, ParseError | ShapeError | Schema.SchemaError | Schema.ValidatorError>;
export function decodeAsync(
  schema: StandardSchemaV1,
  chunks: Source<Uint8Array | string>,
  options?: DecodeOptions & ShapeOptions,
): AsyncResult<unknown, ParseError | ShapeError | Schema.SchemaError | Schema.ValidatorError> {
  const s = shape(schema, options);
  if (!s.ok) {
    if (s.error.reason !== "unavailable") return AsyncResult.error(s.error);
    return toValueAsync(chunks, options).flatMap(value => Schema.parseAsync(schema, value));
  }
  return s.value.decodeAsync(chunks, options);
}

// ----------------------------------------------------------------------------
// toValue: a plain value for any schema to validate
// ----------------------------------------------------------------------------

/**
 * Options for {@link toValue}.
 * @category configuration
 */
export interface ValueOptions extends ParseOptions {
  /** Element names (local names) that are always arrays, even when they occur once or not at all. */
  readonly arrays?: ReadonlyArray<string>;
}

interface ValueFrame {
  /** The element's key in its parent (local name). */
  readonly key: string;
  obj: Record<string, unknown> | undefined;
  text: string;
}

/** Sets an own property, also for `__proto__`, which plain assignment would turn into a prototype change. */
const put = (obj: Record<string, unknown>, key: string, value: unknown): void => {
  if (key === "__proto__") Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  else obj[key] = value;
};

/** Maps tokens to a plain value; see {@link toValue}. */
class ValueBuilder {
  private readonly stack: ValueFrame[] = [];
  private readonly arrays: ReadonlySet<string>;
  result: unknown;

  constructor(arrays: ReadonlyArray<string> | undefined) {
    this.arrays = new Set(arrays);
  }

  push(ev: Event): void {
    if (ev.type === "start") {
      const frame: ValueFrame = { key: ev.name.slice(ev.name.indexOf(":") + 1), obj: undefined, text: "" };
      for (const [n, v] of ev.attrs) {
        if (n === "xmlns" || n.startsWith("xmlns:")) continue;
        frame.obj ??= {} as Record<string, unknown>;
        put(frame.obj, `@${n.slice(n.indexOf(":") + 1)}`, v);
      }
      const parent = this.stack[this.stack.length - 1];
      if (parent) parent.obj ??= {} as Record<string, unknown>;
      this.stack.push(frame);
    } else if (ev.type === "text") {
      this.stack[this.stack.length - 1]!.text += ev.text;
    } else {
      const done = this.stack.pop()!;
      let value: unknown;
      if (done.obj === undefined) value = done.text;
      else {
        const text = done.text.trim();
        if (text !== "") put(done.obj, "#text", text);
        value = done.obj;
      }
      const parent = this.stack[this.stack.length - 1];
      if (!parent) {
        this.result = value;
        return;
      }
      const obj = parent.obj!;
      const prior = Object.hasOwn(obj, done.key) ? obj[done.key] : undefined;
      if (prior === undefined) put(obj, done.key, this.arrays.has(done.key) ? [value] : value);
      else if (Array.isArray(prior)) prior.push(value);
      else put(obj, done.key, [prior, value]);
    }
  }
}

/**
 * Turn a document into a plain value, with no schema involved: the input for any Standard
 * Schema validator after checking the result of {@link toValue}.
 *
 * - An element with no attributes and no child elements is its text (`<a>x</a>` → `"x"`, `<a/>` →
 *   `""`).
 * - Otherwise it is an object: attributes as `"@name"`, child elements by local name, and any
 *   non-blank text as `"#text"` (trimmed).
 * - A name that occurs more than once among siblings becomes an array in document order. A name
 *   that occurs once stays a single value, unless it is listed in `options.arrays`. (An element
 *   that is absent is simply missing, even from `arrays`.)
 * - Everything is text: let the schema convert numbers and booleans.
 * - Names are local names (prefixes dropped) and `xmlns` declarations are ignored. A document
 *   element named `__proto__` or `constructor` is an ordinary key, never a prototype change.
 *
 * The document is fully checked for well-formedness; namespaces are not resolved. Use
 * {@link parse} when you need a tree with namespaces.
 *
 * @param v - XML text.
 * @param options - Input size and nesting limits, and `arrays`.
 * @returns `Ok` with the value, or `Err` with a {@link ParseError}.
 * @example
 * ```ts
 * Xml.toValue(`<o id="7"><i>a</i><i>b</i><note>x</note></o>`).getOrThrow();
 * // { "@id": "7", i: ["a", "b"], note: "x" }
 * ```
 * @category decoding
 */
export const toValue: (v: string, options?: ValueOptions) => Result<unknown, ParseError> =
  /* @__PURE__ */ Result.fn(function* toValue(v: string, options?: ValueOptions) {
  const b = new ValueBuilder(options?.arrays);
  try {
    for (const ev of scan(v, options)) b.push(ev);
  } catch (e) {
    return yield* Result.error(toParseError(e));
  }
  return b.result as unknown;
});

/**
 * {@link toValue} for input that arrives in pieces.
 *
 * @param chunks - `Uint8Array` or string chunks, split anywhere.
 * @param options - Input size and nesting limits, and `arrays`.
 * @example
 * ```ts
 * const value = await Xml.toValueAsync(["<i><name>Ada", "</name></i>"]);
 * if (value.ok) console.log(value.value); // { name: "Ada" }
 * ```
 * @category decoding
 */
export function toValueAsync(
  chunks: Source<Uint8Array | string>,
  options?: ValueOptions,
): AsyncResult<unknown, ParseError> {
  return Result.fromAsync(async () => {
    const b = new ValueBuilder(options?.arrays);
    for await (const failure of steps(chunks, options, undefined, false, (ev) => b.push(ev))) {
      if (failure) return Result.error(failure);
    }
    return Result.ok(b.result);
  });
}
