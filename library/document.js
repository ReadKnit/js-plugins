// `readknit/document`: shared document helpers used by all export plugins,
// matching the behavior of ReadKnit's Rust `rknit-api` contract helpers:
// - traversing sections in reading order,
// - looking up missing-page placeholders,
// - extracting plain text from IR content,
// - rewriting internal links between sections,
// - formatting publication dates and source hosts,
// - generating filesystem-safe export filenames.
//
// Also provides Unicode-aware text and encoding primitives matching their Rust
// counterparts.

"use strict";

// Text and encoding primitives matching Rust's `str` and `char` semantics.

const WHITE_SPACE = /\p{White_Space}/u;
const ALPHANUMERIC = /[\p{Alphabetic}\p{N}]/u;
const CONTROL = /\p{Cc}/u;

/** Matches Rust's `char::is_whitespace` (Unicode `White_Space` property). */
const isWhitespace = (c) => WHITE_SPACE.test(c);

/** Matches Rust's `char::is_alphanumeric` (Unicode `Alphabetic` or `Number`). */
const isAlphanumeric = (c) => ALPHANUMERIC.test(c);

/** Matches Rust's `char::is_control` (Unicode general category `Cc`). */
const isControl = (c) => CONTROL.test(c);

/** Matches Rust's `str::trim`, `str::trim_start`, and `str::trim_end` using
 * Unicode `White_Space` (which differs from JavaScript's `String.prototype.trim`). */
const trim = (text) => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
const trimStart = (text) => text.replace(/^\p{White_Space}+/u, "");
const trimEnd = (text) => text.replace(/\p{White_Space}+$/u, "");

/** Matches Rust's `str::split_whitespace`, splitting on runs of Unicode whitespace. */
const splitWhitespace = (text) => text.split(/\p{White_Space}+/u).filter((word) => word !== "");

/** Matches Rust's `str::lines`, stripping `\n` and `\r\n` terminators. A
 * trailing newline does not produce an empty final line, and a trailing `\r`
 * without `\n` is preserved. */
function lines(text) {
  const ended = text.split("\n");
  const last = ended.pop();
  const all = ended.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  return last === "" ? all : [...all, last];
}

/** Encodes `text` as UTF-8 bytes (matching Rust's `str::as_bytes`). */
function encodeUtf8(text) {
  const bytes = [];
  for (const c of text) {
    const p = c.codePointAt(0);
    if (p < 0x80) {
      bytes.push(p);
    } else if (p < 0x800) {
      bytes.push(0xc0 | (p >> 6), 0x80 | (p & 0x3f));
    } else if (p < 0x10000) {
      bytes.push(0xe0 | (p >> 12), 0x80 | ((p >> 6) & 0x3f), 0x80 | (p & 0x3f));
    } else {
      bytes.push(0xf0 | (p >> 18), 0x80 | ((p >> 12) & 0x3f), 0x80 | ((p >> 6) & 0x3f), 0x80 | (p & 0x3f));
    }
  }
  return Uint8Array.from(bytes);
}

/** Decodes `bytes` as UTF-8, matching Rust's `String::from_utf8_lossy`. Each
 * maximal invalid byte subsequence is replaced with U+FFFD. */
function decodeUtf8Lossy(bytes) {
  const between = (b, low, high) => b !== undefined && b >= low && b <= high;
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const lead = bytes[i];
    // Expected byte length for `lead` and valid range for its second byte;
    // any subsequent bytes must be standard UTF-8 continuation bytes (0x80..0xBF).
    const [width, low, high] =
      lead < 0x80 ? [1, 0, 0]
      : lead >= 0xc2 && lead <= 0xdf ? [2, 0x80, 0xbf]
      : lead === 0xe0 ? [3, 0xa0, 0xbf]
      : lead === 0xed ? [3, 0x80, 0x9f]
      : lead >= 0xe1 && lead <= 0xef ? [3, 0x80, 0xbf]
      : lead === 0xf0 ? [4, 0x90, 0xbf]
      : lead >= 0xf1 && lead <= 0xf3 ? [4, 0x80, 0xbf]
      : lead === 0xf4 ? [4, 0x80, 0x8f]
      : [0, 0, 0];
    let end = i + 1;
    if (width > 1 && between(bytes[end], low, high)) {
      end += 1;
      while (end < i + width && between(bytes[end], 0x80, 0xbf)) {
        end += 1;
      }
    }
    if (width === 0 || end < i + width) {
      out += "\uFFFD";
    } else {
      let point = width === 1 ? lead : lead & (0xff >> (width + 1));
      for (let k = i + 1; k < end; k += 1) {
        point = (point << 6) | (bytes[k] & 0x3f);
      }
      out += String.fromCodePoint(point);
    }
    i = end;
  }
  return out;
}

/** Percent-decodes `text` into raw bytes, matching
 * `percent_encoding::percent_decode_str` (`%XX` hex sequences become bytes). */
function percentDecodeStr(text) {
  const bytes = encodeUtf8(text);
  const hex = (b) => (b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1);
  const out = [];
  for (let i = 0; i < bytes.length; i += 1) {
    const [high, low] = bytes[i] === 0x25 ? [hex(bytes[i + 1]), hex(bytes[i + 2])] : [-1, -1];
    if (high >= 0 && low >= 0) {
      out.push(high * 16 + low);
      i += 2;
    } else {
      out.push(bytes[i]);
    }
  }
  return Uint8Array.from(out);
}

/** Escapes `&`, `<`, `>`, `"`, and `'` as HTML entities (matching
 * `htmlescape::encode_minimal`). */
const encodeMinimal = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" })[c]);

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Encodes `bytes` as standard padded base64 (RFC 4648). */
function encodeBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += BASE64[n >> 18] + BASE64[(n >> 12) & 63];
    out += (i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? BASE64[n & 63] : "=");
  }
  return out;
}

/** Decodes padded base64 `text` into bytes, returning null if the input is
 * malformed or contains padding before the final block. */
function decodeBase64(text) {
  if (text.length % 4 !== 0) {
    return null;
  }
  const value = (c) => {
    const at = BASE64.indexOf(c);
    return c === undefined || at === -1 ? null : at;
  };
  const out = [];
  for (let i = 0; i < text.length; i += 4) {
    const [a, b] = [value(text[i]), value(text[i + 1])];
    if (a === null || b === null) {
      return null;
    }
    out.push(((a << 2) | (b >> 4)) & 0xff);
    const [c, d] = [text[i + 2], text[i + 3]];
    const last = i + 4 === text.length;
    if (last && c === "=" && d === "=") {
      continue;
    }
    const third = value(c);
    if (third === null) {
      return null;
    }
    out.push(((b << 4) | (third >> 2)) & 0xff);
    if (last && d === "=") {
      continue;
    }
    const fourth = value(d);
    if (fourth === null) {
      return null;
    }
    out.push(((third << 6) | fourth) & 0xff);
  }
  return Uint8Array.from(out);
}

// Document helpers

/** Maps IR asset `mime_type` enum names to MIME media types. */
const MIME_TYPES = { PNG: "image/png", JPEG: "image/jpeg", SVG: "image/svg+xml", GIF: "image/gif", WEBP: "image/webp" };

/** Flattens `document.sections` (including nested subsections) in reading order.
 * A section's 1-based index in the returned array is its display order. */
function sectionsInOrder(document) {
  const out = [];
  const collect = (sections) =>
    sections.forEach((section) => {
      out.push(section);
      collect(section.sections);
    });
  collect(document.sections);
  return out;
}

/** Returns the `document.missing` entry if `section` is a placeholder for a
 * page that failed to load, or undefined otherwise. */
const missingPage = (document, section) =>
  document.missing.find((item) => item.kind === "page" && item.address === section.attribution.source);

/** Sanitizes `raw` into a cross-format anchor ID containing only ASCII letters,
 * digits, `-`, `_`, and `.`, prefixed with `id-` if it does not start with a
 * letter. */
function anchorId(raw) {
  const cleaned = [...trim(raw)].map((c) => (/^[A-Za-z0-9_.-]$/.test(c) ? c : "-")).join("");
  return cleaned === "" || /^[A-Za-z]/.test(cleaned) ? cleaned : `id-${cleaned}`;
}

/** Visits every inline in `content`, recursing into styled spans and links. */
function visitContent(content, visit) {
  for (const inline of content) {
    visit(inline);
    if (inline.type === "styled" || inline.type === "link") {
      visitContent(inline.content, visit);
    }
  }
}

/** Visits every inline in `blocks` in reading order. The `visit` callback may
 * mutate inlines in place (matching Rust's `visit_inlines_mut`). */
function visitInlines(blocks, visit) {
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
      case "paragraph":
        visitContent(block.content, visit);
        break;
      case "list":
        block.items.forEach((item) => visitInlines(item, visit));
        break;
      case "quote":
        visitInlines(block.blocks, visit);
        break;
      case "definitions":
        block.entries.forEach((entry) => (entry.type === "term" ? visitContent(entry.content, visit) : visitInlines(entry.blocks, visit)));
        break;
      case "table":
        visitContent(block.caption, visit);
        block.rows.forEach((row) => row.forEach((cell) => visitContent(cell.content, visit)));
        break;
    }
  }
}

/** Extracts plain text from `content`, stripping markup. Images are represented
 * by their alt text unless the `alt` flag is false. */
function inlinesText(content, alt = true) {
  let out = "";
  let afterImage = false;
  const write = (content) => {
    for (const inline of content) {
      switch (inline.type) {
        case "text":
        case "code":
        case "math":
          if (inline.text !== "") {
            out += inline.text;
            afterImage = false;
          }
          break;
        case "image":
          if (alt && inline.alt !== "") {
            out += (afterImage ? " " : "") + inline.alt;
            afterImage = true;
          }
          break;
        case "styled":
        case "link":
          write(inline.content);
          break;
        case "line_break":
          out += "\n";
          afterImage = false;
          break;
      }
    }
  };
  write(content);
  return out;
}

/** Extracts plain text from `blocks`, separating top-level blocks with blank
 * lines. Image alt text is omitted when `alt` is false. */
function plainText(blocks, alt = true) {
  const inlines = (content) => inlinesText(content, alt);
  const text = (block) => {
    switch (block.type) {
      case "heading":
      case "paragraph":
        return inlines(block.content);
      case "list":
        return block.items.map((item) => plainText(item, alt)).join("\n");
      case "quote":
        return plainText(block.blocks, alt);
      case "code":
        return block.text;
      case "definitions":
        return block.entries.map((entry) => (entry.type === "term" ? inlines(entry.content) : plainText(entry.blocks, alt))).join("\n");
      case "table":
        return [inlines(block.caption), ...block.rows.map((row) => row.map((cell) => inlines(cell.content)).join("\t"))]
          .filter((line) => line !== "")
          .join("\n");
    }
    return "";
  };
  return blocks.map(text).filter((part) => part !== "").join("\n\n");
}

/** Normalizes a page URL and strips its fragment so it matches URLs resolved
 * against a page (for example, adding a trailing slash to a bare origin). */
function pageKey(address) {
  try {
    const url = new URL(address);
    url.hash = "";
    return url.href;
  } catch {
    return address.split("#")[0];
  }
}

/** Rewrites internal links between sections for multi-file exporters. Links to
 * pages in the document are rewritten to the target section's file (preserving
 * fragments), while external links are left unchanged. `fileOf(order, section)`
 * returns the output filename for a section's 1-based display order. */
class Links {
  constructor(document, fileOf) {
    this.files = new Map();
    sectionsInOrder(document).forEach((section, at) => {
      if (section.attribution.source !== "") {
        this.files.set(pageKey(section.attribution.source), { order: at + 1, file: fileOf(at + 1, section) });
      }
    });
  }

  /** Resolves `href` to `{order, file, id}` if it targets a page in the document,
   * or null otherwise. `id` is the sanitized fragment anchor, or null when the
   * link targets the page itself. */
  target(href) {
    const found = this.files.get(pageKey(href));
    if (found === undefined) {
      return null;
    }
    // Decode percent-encoded fragments and apply the same sanitization used for
    // document anchors.
    const hash = href.indexOf("#");
    const id = anchorId(decodeUtf8Lossy(percentDecodeStr(hash === -1 ? "" : href.slice(hash + 1))));
    return { order: found.order, file: found.file, id: id === "" ? null : id };
  }

  /** Rewrites `href` relative to `file`, leaving external URLs unchanged. */
  localize(href, file) {
    const target = this.target(href);
    if (target === null) {
      return href;
    }
    if (target.id === null) {
      return target.file;
    }
    return target.file === file ? `#${target.id}` : `${target.file}#${target.id}`;
  }
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Parses `section`'s publication date as `{text, date}`, or returns null if
 * none is present. ISO 8601 dates are formatted as `text` (e.g., "2 September
 * 2019") with `date` set to `YYYY-MM-DD`; other date strings are returned as
 * `text` with `date: null`. */
function published(section) {
  const stated = trim(section.attribution.published);
  if (stated === "") {
    return null;
  }
  // ISO 8601 dates start with YYYY-MM-DD (e.g., "2019-09-02" or "2019-09-02T12:59:44Z").
  const day = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(stated);
  const [year, month, ofMonth] = day === null ? [] : day.slice(1).map(Number);
  return month >= 1 && month <= 12 && ofMonth >= 1 && ofMonth <= 31
    ? { text: `${ofMonth} ${MONTHS[month - 1]} ${year}`, date: day[0] }
    : { text: stated, date: null };
}

/** Converts a section title into a filesystem-safe lowercase slug. */
function slug(title) {
  let slug = "";
  for (const c of title) {
    if (isAlphanumeric(c)) {
      slug += c.toLowerCase();
    } else if (slug !== "" && !slug.endsWith("-")) {
      slug += "-";
    }
    if ([...slug].length >= 60) {
      break;
    }
  }
  slug = slug.replace(/-+$/, "");
  return slug === "" ? "chapter" : slug;
}

/** Extracts the hostname from `section`'s source URL for attribution, or
 * returns null when unavailable (for example, `file:` URLs). */
function sourceHost(section) {
  try {
    return new URL(section.attribution.source).hostname || null;
  } catch {
    return null;
  }
}

/** Builds a single-line, filesystem-safe filename stem from `title`, matching
 * Rust's `safe_export_stem`. */
function safeExportStem(title) {
  let cleaned = "";
  let length = 0;
  let lastSpace = false;
  for (const c of trim(title)) {
    const mapped = '/\\:*?"<>|'.includes(c) ? "-" : isControl(c) ? " " : c;
    if (isWhitespace(mapped)) {
      if (cleaned !== "" && !lastSpace) {
        cleaned += " ";
        length += 1;
        lastSpace = true;
      }
    } else {
      cleaned += mapped;
      length += 1;
      lastSpace = false;
    }
    if (length >= 80) {
      break;
    }
  }
  return trim(trim(cleaned).replace(/^\.+|\.+$/g, "")) || "Book";
}

module.exports = {
  isWhitespace,
  isAlphanumeric,
  isControl,
  trim,
  trimStart,
  trimEnd,
  splitWhitespace,
  lines,
  encodeUtf8,
  decodeUtf8Lossy,
  percentDecodeStr,
  encodeMinimal,
  encodeBase64,
  decodeBase64,
  MIME_TYPES,
  sectionsInOrder,
  missingPage,
  anchorId,
  visitInlines,
  inlinesText,
  plainText,
  pageKey,
  Links,
  published,
  slug,
  sourceHost,
  safeExportStem,
};
