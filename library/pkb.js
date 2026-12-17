"use strict";

const { isControl, isWhitespace, trim } = require("readknit/document");

const yamlQuote = (value) =>
  `"${value.replaceAll("\r", "").replace(/[\\"\n]/g, (c) => (c === "\n" ? "\\n" : `\\${c}`))}"`;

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
  return cleaned.replace(/^[\p{White_Space}.-]+|[\p{White_Space}.-]+$/gu, "") || fallback;
}

module.exports = { safeNoteTitle, yamlQuote };
