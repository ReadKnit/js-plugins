// `readknit/markdown`: renders IR content as CommonMark with GFM tables and
// strikethrough, matching ReadKnit's Rust `markdown` module in `rknit-plugins`:
// - `Markdown`: renders IR blocks and inlines.
// - `escapeText`: escapes text so Markdown displays it literally.
// - `escapeLineStart`: escapes leading syntax that would start a block construct.
// - `codeSpan`: formats an inline code span safely.
// - `linkDestination`: percent-encodes characters that would terminate a URL.
// - `STYLE_MARKERS`: delimiter pairs for inline text styles.
// - `quoted`: prefixes lines with blockquote markers.
// - `fence` and `fenced`: compute safe code fences and format fenced code blocks.

"use strict";

const { encodeMinimal, isAlphanumeric, lines, splitWhitespace, trim, trimEnd } = require("readknit/document");

/** Private-use sentinel for hard line breaks during inline assembly; each block
 * context converts it into its own line-break syntax. */
const LINE_BREAK = "\uE000";

const ENTITY = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;
const ORDERED_MARKER = /^([0-9]+)([.)])(\p{White_Space}|$)/u;
const RULE_LIKE = /^(=+|-+)\p{White_Space}*$/u;

/** Opening and closing delimiter pairs `[open, close]` for each inline style. */
const STYLE_MARKERS = {
  strong: ["**", "**"],
  emphasis: ["*", "*"],
  strikethrough: ["~~", "~~"],
  superscript: ["<sup>", "</sup>"],
  subscript: ["<sub>", "</sub>"],
  keyboard: ["<kbd>", "</kbd>"],
};

/** Escapes Markdown syntax characters in `text` so it renders literally. */
function escapeText(text) {
  const chars = [...text];
  let out = "";
  chars.forEach((c, i) => {
    if ("\\`*[]<".includes(c)) {
      out += `\\${c}`;
    } else if (c === "_") {
      // Underscores inside alphanumeric words do not trigger emphasis in GFM.
      const insideWord = i > 0 && isAlphanumeric(chars[i - 1]) && i + 1 < chars.length && isAlphanumeric(chars[i + 1]);
      out += insideWord ? "_" : "\\_";
    } else {
      out += c;
    }
  });
  return out.replace(ENTITY, "&amp;$1;");
}

/** Percent-encodes characters that would break a Markdown link destination. */
const linkDestination = (url) =>
  trim(url).replaceAll(" ", "%20").replaceAll("(", "%28").replaceAll(")", "%29").replaceAll("<", "%3C").replaceAll(">", "%3E");

/** Splits assembled inline text on `LINE_BREAK` sentinels and trims each line. */
const inlineLines = (raw) => raw.split(LINE_BREAK).map(trim);

/** Escapes leading characters that Markdown would otherwise parse as a heading,
 * blockquote, list marker, or horizontal rule. */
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

/** Formats `raw` as an inline code span to be appended after `out`. */
function codeSpan(raw, out) {
  const text = raw.replace(/[\n\r]/g, " ");
  // Adjacent backtick code spans would merge into a longer delimiter, so fall
  // back to an HTML `<code>` element when preceded by a backtick.
  if (out.endsWith("`")) {
    return `<code>${encodeMinimal(text)}</code>`;
  }
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** Renders IR blocks as Markdown. `href(url)` rewrites link destinations, and
 * `linkedAnchors` lists anchor IDs referenced by links so each receives an
 * `<a id="..."></a>` tag (since Markdown has no native anchor syntax). Images
 * keep their asset path or remote URL as-is. */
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

  /** Renders `blocks` into `{isList, isText, text}` records. `isList` keeps
   * nested lists tight under their parent item's text. `isText` marks blocks
   * whose first line is plain text (and can therefore carry an inline `<a id>`),
   * as opposed to block-level markup like code fences, blockquotes, tables, or
   * horizontal rules. */
  written(blocks) {
    return blocks.flatMap((block) => this.block(block));
  }

  block(block) {
    const out = [];
    const text = (text) => ({ isList: false, isText: true, text });
    const markup = (text) => ({ isList: false, isText: false, text });
    // Preceding block anchors are emitted on their own line.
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
        throw new TypeError(`Unknown block type: ${block.type}`);
    }
    if (anchor !== "") {
      // Prepend the anchor to the first line when it is plain text; otherwise place
      // it on a separate line before the block.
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
          // Keep nested lists tight immediately below their parent item's text.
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

  /** Renders a single `inline` node to be appended after `out`. */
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
        // Render math as TeX wrapped in `$` or `$$` for Markdown math extensions;
        // fall back to plain text when no TeX source is available.
        const tex = splitWhitespace(inline.tex ?? "").join(" ");
        if (tex === "") {
          return escapeText(inline.text);
        }
        const dollars = inline.display ? "$$" : "$";
        return dollars + tex + dollars;
      }
    }
    throw new TypeError(`Unknown inline type: ${inline.type}`);
  }
}

/** Formats `markdown` as a blockquote, prefixing non-empty lines with `> `
 * and empty lines with `>`. */
function quoted(markdown) {
  return lines(markdown).map((line) => (line === "" ? ">" : `> ${line}`)).join("\n");
}

/** Returns a backtick fence (at least three backticks) longer than any run of
 * backticks inside `text`. */
function fence(text) {
  let fence = "```";
  while (text.includes(fence)) {
    fence += "`";
  }
  return fence;
}

/** Formats a `code` block as a fenced code block with outer blank lines trimmed. */
function fenced(block) {
  const text = block.text.replace(/^\n+|\n+$/g, "");
  return `${fence(text)}${block.language}\n${text}\n${fence(text)}`;
}

module.exports = { Markdown, STYLE_MARKERS, escapeText, escapeLineStart, codeSpan, linkDestination, quoted, fence, fenced };
