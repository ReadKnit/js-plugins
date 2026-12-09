// `readknit/pkb`: what ReadKnit's knowledge-base formats share (`pkb`
// of the `rknit-plugins` crate, where Obsidian's exporter owns it): a title as the
// name of a note, a page or a folder (`safe_note_title`), and a value as
// YAML writes it between quotes (`yaml_quote`).

"use strict";

const { isControl, isWhitespace, trim } = require("readknit/document");

/** `value` as a YAML string between double quotes: `"` and `\` escaped, a
 * line break as `\n`, a carriage return dropped. */
const yamlQuote = (value) =>
  `"${value.replaceAll("\r", "").replace(/[\\"\n]/g, (c) => (c === "\n" ? "\\n" : `\\${c}`))}"`;

/** `raw` as the name of a note: what a file name or a wikilink can't hold
 * becomes `-`, control characters and runs of white space a single space,
 * at most 64 characters, without `.`, `-` or white space at its ends;
 * `fallback` when nothing is left. */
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
  // A replaced character at either end ("What Is a Tally?") leaves no dash behind
  return cleaned.replace(/^[\p{White_Space}.-]+|[\p{White_Space}.-]+$/gu, "") || fallback;
}

module.exports = { safeNoteTitle, yamlQuote };
