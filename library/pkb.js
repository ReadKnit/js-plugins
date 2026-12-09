// `readknit/pkb`: shared helpers for knowledge-base export formats (matching
// the `pkb` module in `rknit-plugins`). Provides `safeNoteTitle` for sanitizing
// note, page, and folder names, and `yamlQuote` for double-quoted YAML strings.

"use strict";

const { isControl, isWhitespace, trim } = require("readknit/document");

/** Formats `value` as a double-quoted YAML string, escaping `"` and `\`,
 * encoding newlines as `\n`, and stripping carriage returns. */
const yamlQuote = (value) =>
  `"${value.replaceAll("\r", "").replace(/[\\"\n]/g, (c) => (c === "\n" ? "\\n" : `\\${c}`))}"`;

/** Sanitizes `raw` into a safe note or page title. Characters disallowed in
 * filenames or wikilinks become `-`, control characters and whitespace runs
 * collapse to a single space, length is capped at 64 characters, and leading or
 * trailing `.`, `-`, and whitespace are stripped. Returns `fallback` if empty. */
function safeNoteTitle(raw, fallback) {
  let cleaned = "";
  let length = 0;
  let lastSpace = false;
  for (const c of trim(raw)) {
    const mapped = '/\\:*?"<>|#^[]'.includes(c) ? "-" : isControl(c) ? " " : c;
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
    if (length >= 64) {
      break;
    }
  }
  // Strip leading or trailing punctuation left behind by character replacement
  // (for example, trailing `?` in "What Is a Tally?").
  return cleaned.replace(/^[\p{White_Space}.-]+|[\p{White_Space}.-]+$/gu, "") || fallback;
}

module.exports = { safeNoteTitle, yamlQuote };
