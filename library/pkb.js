// `readknit/pkb`: helpers shared by ReadKnit's knowledge-base formats (`pkb` of
// the `rknit-plugins` crate, where the Obsidian exporter defines them). It
// converts a title into the name of a note, page or folder (`safe_note_title`),
// and writes a value as a quoted YAML string (`yaml_quote`).

"use strict";

const { isControl, isWhitespace, trim } = require("readknit/document");

/** Returns `value` as a double-quoted YAML string: `"` and `\` are escaped, a
 * line break becomes `\n`, and a carriage return is removed. */
const yamlQuote = (value) =>
  `"${value.replaceAll("\r", "").replace(/[\\"\n]/g, (c) => (c === "\n" ? "\\n" : `\\${c}`))}"`;

/** Converts `raw` into a note name. Characters that a file name or a wikilink
 * cannot contain become `-`. Control characters and runs of white space become
 * a single space. The result has at most 64 characters and no `.`, `-` or white
 * space at its ends. Returns `fallback` when nothing is left. */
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
  // A replaced character at either end ("What Is a Tally?") must not leave a
  // dash behind
  return cleaned.replace(/^[\p{White_Space}.-]+|[\p{White_Space}.-]+$/gu, "") || fallback;
}

module.exports = { safeNoteTitle, yamlQuote };
