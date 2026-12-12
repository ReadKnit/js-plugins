// `readknit/document`: helpers that every renderer uses to read a document,
// matching ReadKnit's Rust exporters (`contract` of the `rknit-api` crate):
// - the sections in reading order,
// - the missing page that an empty section is a placeholder for,
// - the plain text of content,
// - the links between sections,
// - a page's publication date and source,
// - the file name of an export.
//
// It also provides the text primitives these helpers rely on, with the behavior
// of their Rust counterparts.

"use strict";

// Text primitives that behave like Rust's `str` and `char`

const WHITE_SPACE = /\p{White_Space}/u;
const ALPHANUMERIC = /[\p{Alphabetic}\p{N}]/u;
const CONTROL = /\p{Cc}/u;

/** `char::is_whitespace`: the Unicode White_Space property. */
const isWhitespace = (c) => WHITE_SPACE.test(c);

/** `char::is_alphanumeric`: Alphabetic or a number, as Unicode defines them. */
const isAlphanumeric = (c) => ALPHANUMERIC.test(c);

/** `char::is_control`: a control character (Cc). */
const isControl = (c) => CONTROL.test(c);

/** `str::trim`, `str::trim_start` and `str::trim_end`: remove Unicode white
 * space from the ends of the text. JavaScript's `trim` uses a different
 * definition of white space. */
const trim = (text) => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
const trimStart = (text) => text.replace(/^\p{White_Space}+/u, "");
const trimEnd = (text) => text.replace(/\p{White_Space}+$/u, "");

/** `str::split_whitespace`: returns the words separated by white space. */
const splitWhitespace = (text) => text.split(/\p{White_Space}+/u).filter((word) => word !== "");

/** `str::lines`: returns the lines of `text` without their `\n` or `\r\n`
 * terminators. A terminator at the end of the text does not add an empty line.
 * A final line that has no `\n` keeps a `\r` at its end. */
function lines(text) {
  const ended = text.split("\n");
  const last = ended.pop();
  const all = ended.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  return last === "" ? all : [...all, last];
}

/** `str::as_bytes`: returns the UTF-8 bytes of `text`. */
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

/** `String::from_utf8_lossy`: decodes `bytes` as UTF-8. Each invalid sequence
 * (the longest prefix of a valid sequence, or otherwise one byte) becomes
 * U+FFFD. */
function decodeUtf8Lossy(bytes) {
  const between = (b, low, high) => b !== undefined && b >= low && b <= high;
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const lead = bytes[i];
    // The number of bytes in the sequence that `lead` starts, and the valid
    // range of its second byte. Every later byte is a continuation byte.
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

/** `percent_encoding::percent_decode_str`: returns the bytes of `text`, with
 * each `%` followed by two hex digits decoded into the byte they encode. */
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

/** `htmlescape::encode_minimal`: encodes `&`, `<`, `>`, `"` and `'` as
 * entities. */
const encodeMinimal = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" })[c]);

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Encodes bytes as base64 (RFC 4648, padded). */
function encodeBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += BASE64[n >> 18] + BASE64[(n >> 12) & 63];
    out += (i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? BASE64[n & 63] : "=");
  }
  return out;
}

/** Decodes base64 `text` into bytes. Returns null when the text is not valid
 * base64, or has padding anywhere except at its end. */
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

// Helpers for reading a document

/** The media type for each value of an asset's `mime_type`. */
const MIME_TYPES = { PNG: "image/png", JPEG: "image/jpeg", SVG: "image/svg+xml", GIF: "image/gif", WEBP: "image/webp" };

/** Returns every section of `document` in reading order, including
 * sub-sections. A section's 1-based position in this list is its display order.
 */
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

/** Returns the missing-page entry for `section` when the section is an empty
 * placeholder for a page that could not be read. Returns undefined for any
 * other section. */
const missingPage = (document, section) =>
  document.missing.find((item) => item.kind === "page" && item.address === section.attribution.source);

/** Converts `raw` into an anchor that every format accepts as an id: letters,
 * digits, `-`, `_` and `.`, starting with a letter. Any other character becomes
 * `-`. */
function anchorId(raw) {
  const cleaned = [...trim(raw)].map((c) => (/^[A-Za-z0-9_.-]$/.test(c) ? c : "-")).join("");
  return cleaned === "" || /^[A-Za-z]/.test(cleaned) ? cleaned : `id-${cleaned}`;
}

/** Calls `visit` with every inline of `content`, including nested ones. */
function visitContent(content, visit) {
  for (const inline of content) {
    visit(inline);
    if (inline.type === "styled" || inline.type === "link") {
      visitContent(inline.content, visit);
    }
  }
}

/** Calls `visit` with every inline of `blocks`, including nested ones, in
 * reading order. `visit` may modify the inline it receives
 * (`visit_inlines_mut`). */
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

/** Returns the plain text of `content`, without markup. An image is represented
 * by its description (`alt`), or omitted when `alt` is false. */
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

/** Returns the plain text of `blocks`, one paragraph per block. Image
 * descriptions are omitted when `alt` is false. */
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

/** Returns a page URL without its fragment, normalized the same way as a link
 * resolved against a page (a bare host gains a trailing slash). */
function pageKey(address) {
  try {
    const url = new URL(address);
    url.hash = "";
    return url.href;
  } catch {
    return address.split("#")[0];
  }
}

/** Rewrites links between sections for a renderer that writes one file per
 * section. A link to a page in the document points to that page's file,
 * including the anchor. Links to pages outside the document are unchanged.
 * `fileOf(order, section)` returns the name of the file a section is written
 * to, given its display order. */
class Links {
  constructor(document, fileOf) {
    this.files = new Map();
    sectionsInOrder(document).forEach((section, at) => {
      if (section.attribution.source !== "") {
        this.files.set(pageKey(section.attribution.source), { order: at + 1, file: fileOf(at + 1, section) });
      }
    });
  }

  /** Returns where `href` points in the document, as `{order, file, id}`. `id`
   * is the anchor it names (sanitized like every anchor), or null when it
   * points to the page itself. Returns null for a page that is not in the
   * document. */
  target(href) {
    const found = this.files.get(pageKey(href));
    if (found === undefined) {
      return null;
    }
    // A link's fragment is percent-encoded, and the anchor it names was
    // sanitized like every anchor
    const hash = href.indexOf("#");
    const id = anchorId(decodeUtf8Lossy(percentDecodeStr(hash === -1 ? "" : href.slice(hash + 1))));
    return { order: found.order, file: found.file, id: id === "" ? null : id };
  }

  /** Returns `href` as it is written in the file `file`. */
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

/** Returns the publication date of the page that `section` was read from, as
 * `{text, date}`, or null when the source states none. `text` is the display
 * form: "2 September 2019" when the source states the date in ISO 8601,
 * otherwise the source's own text. `date` is the day in ISO 8601, or null. */
function published(section) {
  const stated = trim(section.attribution.published);
  if (stated === "") {
    return null;
  }
  // An ISO 8601 timestamp starts with the day: "2019-09-02",
  // "2019-09-02T12:59:44Z"
  const day = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(stated);
  const [year, month, ofMonth] = day === null ? [] : day.slice(1).map(Number);
  return month >= 1 && month <= 12 && ofMonth >= 1 && ofMonth <= 31
    ? { text: `${ofMonth} ${MONTHS[month - 1]} ${year}`, date: day[0] }
    : { text: stated, date: null };
}

/** Returns a file-name-safe form of a section title. */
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

/** Returns the host that a section was read from, for crediting the source.
 * Returns null when there is none, for example for a file URL, whose host is
 * empty. */
function sourceHost(section) {
  try {
    return new URL(section.attribution.source).hostname || null;
  } catch {
    return null;
  }
}
/** Returns the file name stem for an export of a document titled `title`: the
 * title on one line, without the characters that file systems reject
 * (`safe_export_stem`). */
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
