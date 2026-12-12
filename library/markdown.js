// `readknit/markdown`: renders content as Markdown (CommonMark with GFM tables
// and strikethrough), matching ReadKnit's Rust exporters (`markdown` of the
// `rknit-plugins` crate):
// - `Markdown` renders blocks.
// - `escapeText` escapes text so that it is displayed literally.
// - `escapeLineStart` escapes a line so that it is read as text.
// - `codeSpan` returns a code span.
// - `linkDestination` returns a destination that cannot end early.
// - `STYLE_MARKERS` contains the markers of each style.
// - `quoted` quotes lines.
// - `fence` and `fenced` return a code block's fence and the fenced code block.

"use strict";

const { encodeMinimal, isAlphanumeric, lines, splitWhitespace, trim, trimEnd } = require("readknit/document");

/** A placeholder for a line break while inline content is assembled. Each
 * context then writes the line break in its own way. */
const LINE_BREAK = "\uE000";

const ENTITY = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;
const ORDERED_MARKER = /^([0-9]+)([.)])(\p{White_Space}|$)/u;
const RULE_LIKE = /^(=+|-+)\p{White_Space}*$/u;

/** The opening and closing markers of each style, as `[open, close]`. */
const STYLE_MARKERS = {
  strong: ["**", "**"],
  emphasis: ["*", "*"],
  strikethrough: ["~~", "~~"],
  superscript: ["<sup>", "</sup>"],
  subscript: ["<sub>", "</sub>"],
  keyboard: ["<kbd>", "</kbd>"],
};

/** Escapes `text` so that Markdown displays it literally. */
function escapeText(text) {
  const chars = [...text];
  let out = "";
  chars.forEach((c, i) => {
    if ("\\`*[]<".includes(c)) {
      out += `\\${c}`;
    } else if (c === "_") {
      // An underscore inside a word never starts emphasis
      const insideWord = i > 0 && isAlphanumeric(chars[i - 1]) && i + 1 < chars.length && isAlphanumeric(chars[i + 1]);
      out += insideWord ? "_" : "\\_";
    } else {
      out += c;
    }
  });
  return out.replace(ENTITY, "&amp;$1;");
}

/** Returns a link or image destination that cannot end early. */
const linkDestination = (url) =>
  trim(url).replaceAll(" ", "%20").replaceAll("(", "%28").replaceAll(")", "%29").replaceAll("<", "%3C").replaceAll(">", "%3E");

/** Splits assembled inline content at its line breaks. */
const inlineLines = (raw) => raw.split(LINE_BREAK).map(trim);

/** Escapes a line of text so that it is not parsed as a heading, quote, list
 * item or rule. */
function escapeLineStart(line) {
  if (line.startsWith("#") || line.startsWith(">") || RULE_LIKE.test(line)) {
    return `\\${line}`;
  }
  if (line.startsWith("- ") || line.startsWith("+ ") || line === "-" || line === "+") {
    return `\\${line}`;
  }
  const found = ORDERED_MARKER.exec(line);
  if (found !== null) {
    const digits = found[1].length;
    return `${line.slice(0, digits)}\\${line.slice(digits)}`;
  }
  return line;
}

const indentContinuationLines = (text, indent) =>
  lines(text)
    .map((line, i) => (i === 0 || line === "" ? line : indent + line))
    .join("\n");

/** Returns a code span to be written after `out`. */
function codeSpan(raw, out) {
  const text = raw.replace(/[\n\r]/g, " ");
  // Two adjacent code spans would be parsed as one longer delimiter, so the
  // second is written as HTML instead
  if (out.endsWith("`")) {
    return `<code>${encodeMinimal(text)}</code>`;
  }
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** Renders a section's content as Markdown. `href(href)` returns a link's
 * target. `linkedAnchors` contains the anchors that some link points to; each
 * gets an `<a id>` of its own, because Markdown has no ids. An image keeps its
 * source: an asset's path, or any other image's URL. */
class Markdown {
  constructor({ href, linkedAnchors }) {
    this.href = href;
    this.linkedAnchors = linkedAnchors;
  }

  blocks(blocks) {
    return this.written(blocks)
      .map((written) => written.text)
      .join("\n\n");
  }

  anchors(anchors) {
    return anchors
      .filter((id) => this.linkedAnchors.has(id))
      .map((id) => `<a id="${id}"></a>`)
      .join("");
  }

  /** Returns the rendered blocks, each as `{isList, isText, text}`. `isList`
   * keeps a list tight under the text of the item that contains it. `isText`
   * marks a block that starts with a line of text, which can carry an anchor.
   * The first line of a code block, quote, table or rule is markup and cannot.
   */
  written(blocks) {
    return blocks.flatMap((block) => this.block(block));
  }

  block(block) {
    const out = [];
    const text = (text) => ({ isList: false, isText: true, text });
    const markup = (text) => ({ isList: false, isText: false, text });
    // The anchors that precede the block go on a line of their own
    const before = this.anchors(block.anchors ?? []);
    if (before !== "") {
      out.push(text(before));
    }
    const anchor = this.anchors(block.id == null ? [] : [block.id]);
    const own = [];
    const push = (written) => {
      if (written.text !== "") {
        own.push(written);
      }
    };
    switch (block.type) {
      case "heading": {
        const level = Math.min(Math.max(block.level, 1), 6);
        out.push(markup(`${"#".repeat(level)} ${anchor}${inlineLines(this.inlines(block.content)).join(" ")}`));
        return out;
      }
      case "paragraph":
        push(text(this.paragraph(block.content)));
        break;
      case "list":
        push({ isList: true, isText: false, text: this.list(block) });
        break;
      case "quote":
        push(markup(quoted(this.blocks(block.blocks))));
        break;
      case "code":
        push(markup(fenced(block)));
        break;
      case "definitions":
        for (const entry of block.entries) {
          if (entry.type === "term") {
            push(text(`**${inlineLines(this.inlines(entry.content)).join(" ")}**`));
          } else {
            this.written(entry.blocks).forEach(push);
          }
        }
        break;
      case "table":
        if (block.caption.length > 0) {
          push(text(this.paragraph(block.caption)));
        }
        push(markup(this.table(block.rows)));
        break;
      case "rule":
        push(markup("---"));
        break;
      default:
        throw new TypeError(`A block of the type ${block.type}`);
    }
    if (anchor !== "") {
      // The anchor goes on the first line of the block it names when that line
      // is text, otherwise on a line of its own before the block
      const first = own[0];
      if (first !== undefined && first.isText) {
        first.text = anchor + first.text;
      } else {
        own.unshift(text(anchor));
      }
    }
    return out.concat(own);
  }

  paragraph(content) {
    return inlineLines(this.inlines(content)).map(escapeLineStart).join("\\\n");
  }

  list({ ordered, start, items }) {
    const written = items.map((item, at) => {
      const marker = ordered ? `${start + at}. ` : "- ";
      let body = "";
      for (const block of this.written(item)) {
        if (body !== "") {
          // A list directly under its item's text stays tight
          body += block.isList ? "\n" : "\n\n";
        }
        body += block.text;
      }
      return trimEnd(marker + indentContinuationLines(body, " ".repeat(marker.length)));
    });
    return written.join(written.some((item) => item.includes("\n\n")) ? "\n\n" : "\n");
  }

  table(rows) {
    const cells = rows.map((row) => row.map((cell) => inlineLines(this.inlines(cell.content)).join("<br>").replaceAll("|", "\\|")));
    if (cells.length === 0) {
      return "";
    }
    const width = Math.max(...cells.map((row) => row.length));
    const line = (row) => `| ${[...row, ...Array(width - row.length).fill("")].join(" | ")} |`;
    return [line(cells[0]), line(Array(width).fill("---")), ...cells.slice(1).map(line)].join("\n");
  }

  inlines(content) {
    let out = "";
    for (const inline of content) {
      out += this.inline(inline, out);
    }
    return out;
  }

  /** Returns the Markdown of `inline`, to be written after `out`. */
  inline(inline, out) {
    switch (inline.type) {
      case "text":
        return escapeText(inline.text);
      case "styled": {
        const [open, close] = STYLE_MARKERS[inline.style];
        return open + this.inlines(inline.content) + close;
      }
      case "code":
        return codeSpan(inline.text, out);
      case "link":
        return `[${this.inlines(inline.content)}](${linkDestination(this.href(inline.href))})`;
      case "image": {
        const src = inline.source.type === "asset" ? inline.source.path : inline.source.url;
        return `![${escapeText(inline.alt)}](${linkDestination(src)})`;
      }
      case "line_break":
        return LINE_BREAK;
      case "anchor":
        return this.anchors([inline.id]);
      case "math": {
        // Math is written as TeX between dollar signs, which Markdown math
        // extensions parse. When the page provided no TeX, its text is written
        // instead.
        const tex = splitWhitespace(inline.tex ?? "").join(" ");
        if (tex === "") {
          return escapeText(inline.text);
        }
        const dollars = inline.display ? "$$" : "$";
        return dollars + tex + dollars;
      }
    }
    throw new TypeError(`An inline of the type ${inline.type}`);
  }
}

/** Quotes `markdown`: each line is prefixed with `> `, and an empty line
 * becomes `>`. */
function quoted(markdown) {
  return lines(markdown).map((line) => (line === "" ? ">" : `> ${line}`)).join("\n");
}

/** Returns the fence for a code block containing `text`: three or more
 * backticks, long enough that no run of backticks in the text closes the block
 * early. */
function fence(text) {
  let fence = "```";
  while (text.includes(fence)) {
    fence += "`";
  }
  return fence;
}

/** Returns a `code` block fenced, without the blank lines at its ends. */
function fenced(block) {
  const text = block.text.replace(/^\n+|\n+$/g, "");
  return `${fence(text)}${block.language}\n${text}\n${fence(text)}`;
}

module.exports = { Markdown, STYLE_MARKERS, escapeText, escapeLineStart, codeSpan, linkDestination, quoted, fence, fenced };
