// `readknit/document`: what every renderer reads of a document besides its
// data, as ReadKnit's own exporters read it (`contract` of the `rknit-api` crate:
// its sections in reading order, the page a section stands for when the read
// could not get it, the text of its content, the links between sections,
// when a page was published and where it comes from; and the name an export
// is saved by), with the text primitives they rest on, as Rust has them.

"use strict";

// Text, as Rust's `str` and `char` have it

const WHITE_SPACE = /\p{White_Space}/u;
const ALPHANUMERIC = /[\p{Alphabetic}\p{N}]/u;
const CONTROL = /\p{Cc}/u;

/** `char::is_whitespace`: White_Space, as Unicode defines it. */
const isWhitespace = (c) => WHITE_SPACE.test(c);

/** `char::is_alphanumeric`: Alphabetic or a number, as Unicode defines them. */
const isAlphanumeric = (c) => ALPHANUMERIC.test(c);

/** `char::is_control`: a control character (Cc). */
const isControl = (c) => CONTROL.test(c);

/** `str::trim`, `str::trim_start` and `str::trim_end`: without the white
 * space Unicode defines at its ends (which JavaScript's `trim` is not). */
const trim = (text) => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
const trimStart = (text) => text.replace(/^\p{White_Space}+/u, "");
const trimEnd = (text) => text.replace(/\p{White_Space}+$/u, "");

/** `str::split_whitespace`: the words between white space. */
const splitWhitespace = (text) => text.split(/\p{White_Space}+/u).filter((word) => word !== "");

/** `str::lines`: the lines of `text`, each without its `\n` or `\r\n`; a
 * last line ending the text adds none, and one the text ends without a
 * `\n` keeps a `\r` at its end. */
function lines(text) {
  const ended = text.split("\n");
  const last = ended.pop();
  const all = ended.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  return last === "" ? all : [...all, last];
}

/** `str::as_bytes`: the UTF-8 bytes of `text`. */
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

/** `String::from_utf8_lossy`: the text `bytes` encode, each invalid sequence
 * (the longest start of a valid one, or else one byte) read as U+FFFD. */
function decodeUtf8Lossy(bytes) {
  const between = (b, low, high) => b !== undefined && b >= low && b <= high;
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const lead = bytes[i];
    // The bytes the sequence `lead` starts takes, and the range of its
    // second byte; any later one is a continuation byte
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

/** `percent_encoding::percent_decode_str`: the bytes of `text`, each `%`
 * followed by two hex digits read as the byte they write. */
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

/** `htmlescape::encode_minimal`: `&`, `<`, `>`, `"` and `'` as entities. */
const encodeMinimal = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" })[c]);

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Bytes as base64 (RFC 4648, padded). */
function encodeBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += BASE64[n >> 18] + BASE64[(n >> 12) & 63];
    out += (i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? BASE64[n & 63] : "=");
  }
  return out;
}

/** The bytes `text` encodes in base64; null for text that is no base64, its
 * padding anywhere but at its end. */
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

// What a renderer reads of a document

/** The media type of an asset's `mime_type`. */
const MIME_TYPES = { PNG: "image/png", JPEG: "image/jpeg", SVG: "image/svg+xml", GIF: "image/gif", WEBP: "image/webp" };

/** Every section of `document` in reading order, sub-sections included. A
 * section's place in this list, counted from 1, is its display order. */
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

/** The page `section` stands for, when it is one the read of `document`
 * could not get: an empty section in its place. Undefined for any other. */
const missingPage = (document, section) =>
  document.missing.find((item) => item.kind === "page" && item.address === section.attribution.source);

/** `raw` as an anchor every format accepts as an id: letters, digits, `-`,
 * `_` and `.`, starting with a letter. Anything else becomes `-`. */
function anchorId(raw) {
  const cleaned = [...trim(raw)].map((c) => (/^[A-Za-z0-9_.-]$/.test(c) ? c : "-")).join("");
  return cleaned === "" || /^[A-Za-z]/.test(cleaned) ? cleaned : `id-${cleaned}`;
}

/** Calls `visit` with every inline of `content`, nested ones included. */
function visitContent(content, visit) {
  for (const inline of content) {
    visit(inline);
    if (inline.type === "styled" || inline.type === "link") {
      visitContent(inline.content, visit);
    }
  }
}

/** Calls `visit` with every inline of `blocks`, nested ones included, in
 * reading order; `visit` may change the inline it is handed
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

/** The text of `content` as it reads, without markup, an image's
 * description (`alt`) standing for the image; nothing for it without `alt`. */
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

/** The text of `blocks` as it reads, one block per paragraph; without the
 * images' descriptions without `alt`. */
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

/** A page address without its fragment, spelled the way a link resolved
 * against a page spells it (a bare host gains its trailing slash). */
function pageKey(address) {
  try {
    const url = new URL(address);
    url.hash = "";
    return url.href;
  } catch {
    return address.split("#")[0];
  }
}

/** Links between sections, as a renderer that writes a file per section
 * writes them: a link to a page the document holds points at that page's
 * file, down to the anchor. Links to pages outside the document stay.
 * `fileOf(order, section)` names the file a section is written to, from its
 * display order. */
class Links {
  constructor(document, fileOf) {
    this.files = new Map();
    sectionsInOrder(document).forEach((section, at) => {
      if (section.attribution.source !== "") {
        this.files.set(pageKey(section.attribution.source), { order: at + 1, file: fileOf(at + 1, section) });
      }
    });
  }

  /** Where `href` lands in the document, `{order, file, id}`, `id` the
   * anchor it names (cleaned as every anchor is) or null for the page
   * itself; null for a page the document does not hold. */
  target(href) {
    const found = this.files.get(pageKey(href));
    if (found === undefined) {
      return null;
    }
    // A link writes its fragment percent-encoded; the anchor it names went
    // through the same cleaning as every anchor
    const hash = href.indexOf("#");
    const id = anchorId(decodeUtf8Lossy(percentDecodeStr(hash === -1 ? "" : href.slice(hash + 1))));
    return { order: found.order, file: found.file, id: id === "" ? null : id };
  }

  /** `href` as the file `file` writes it. */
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

/** When the page `section` was read from was published, as its source
 * states it: `{text, date}`, `text` as a reader reads it ("2 September
 * 2019" for a day the source states in ISO 8601, else as it states it) and
 * `date` that day as ISO 8601 writes it, or null; null when it does not say. */
function published(section) {
  const stated = trim(section.attribution.published);
  if (stated === "") {
    return null;
  }
  // ISO 8601 starts with the day: "2019-09-02", "2019-09-02T12:59:44Z"
  const day = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(stated);
  const [year, month, ofMonth] = day === null ? [] : day.slice(1).map(Number);
  return month >= 1 && month <= 12 && ofMonth >= 1 && ofMonth <= 31
    ? { text: `${ofMonth} ${MONTHS[month - 1]} ${year}`, date: day[0] }
    : { text: stated, date: null };
}

/** A file-name-safe form of a section title. */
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

/** The host a section was read from, to credit it by; null for none, as
 * for a file's address, whose host is empty. */
function sourceHost(section) {
  try {
    return new URL(section.attribution.source).hostname || null;
  } catch {
    return null;
  }
}
/** The name an export of a document titled `title` is saved by: the title
 * without the characters file systems refuse, on one line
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
