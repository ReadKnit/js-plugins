// Roam Research, as a ReadKnit plugin. It writes one `.roam.json` graph to
// import: a page for the book that lists its sections, and a page per section.
// Blocks are nested under their headings, tables use Roam's `{{[[table]]}}`
// chain of cells, math is `$$tex$$` and emphasis is `__italic__`. Every block
// has a 9-character `uid` that is the same in every export of the document, so
// a link to a place in the book is a `((uid))` reference to the block it points
// to.
//
// A plugin is a script that sets `module.exports` to `{metadata, render}`. Code
// shared with ReadKnit's other formats comes from the library that the
// extension provides to plugins (`require("readknit/<module>")`, see the
// `library` folder). The engine defines the plugin contract (`rknit-api`), and
// `rknit-wasm` declares it for TypeScript (`ReadKnitPlugin`).

"use strict";

const { Links, encodeUtf8, inlinesText, missingPage, safeExportStem, sectionsInOrder, splitWhitespace, trim, visitInlines } =
  require("readknit/document");
const { fence } = require("readknit/markdown");
const { safeNoteTitle } = require("readknit/pkb");

const metadata = {
  id: "roam",
  name: "Roam Research (.roam.json)",
  description: "Import-ready graph JSON with nested heading blocks and ((uid)) refs. ReadKnit is not affiliated with Roam Research",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PGNpcmNsZSBjeD0iMTYiIGN5PSIxNiIgcj0iMTMiIGZpbGw9IiMzNDNhNDAiLz48Y2lyY2xlIGN4PSIxNiIgY3k9IjkiIHI9IjIuNSIgZmlsbD0iI2ZmZiIvPjxjaXJjbGUgY3g9IjEwIiBjeT0iMTkiIHI9IjIuNSIgZmlsbD0iI2ZmZiIvPjxjaXJjbGUgY3g9IjIyIiBjeT0iMTkiIHI9IjIuNSIgZmlsbD0iI2ZmZiIvPjxwYXRoIGQ9Ik0xNiA5TDEwIDE5SDIyWiIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZmZmIiBzdHJva2Utd2lkdGg9IjEuNSIvPjwvc3ZnPg==",
  version: "0.0.1",
};

const UID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const U64 = (1n << 64n) - 1n;
const rotateLeft = (x, by) => ((x << BigInt(by)) | (x >> BigInt(64 - by))) & U64;

/** Returns the 9-character `uid` of the block `key` in `scope`. It is the same
 * in every export of the document `docKey`. */
function makeUid(docKey, scope, key) {
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  for (const byte of encodeUtf8(`${docKey}|${scope}|${key}`)) {
    h1 = ((h1 ^ BigInt(byte)) * 0x100000001b3n) & U64;
    h2 = ((h2 + BigInt(byte)) * 0x9e3779b97f4a7c15n) & U64;
  }
  let uid = "";
  let bits = h1 ^ rotateLeft(h2, 17);
  for (let i = 0; i < 9; i++) {
    uid += UID_CHARS[Number((bits >> BigInt((i * 6) % 54)) & 0x3fn)];
    bits = rotateLeft(bits, 57) ^ ((h2 * BigInt(i + 1)) & U64);
  }
  return uid;
}

/** Returns the document's date as milliseconds since 1970, UTC. Uses 1 January
 * 2026 when it has none. */
function epochMs({ year, month, day }) {
  if (year < 1970 || month === 0 || day === 0) {
    return 1767225600000;
  }
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return (era * 146097 + doe - 719468) * 86400000;
}

/** Adds to `ids` the anchors that `blocks` contain in their text. */
const anchorsIn = (blocks, ids) => visitInlines(blocks, (inline) => inline.type === "anchor" && inline.id !== "" && ids.push(inline.id));

const STYLES = { strong: "**", emphasis: "__", strikethrough: "~~", superscript: "^^", subscript: "", keyboard: "`" };

function render(document, capabilities, output) {
  const bookTitle = safeNoteTitle(document.details.title, "ReadKnit Book");
  const docKey = trim(document.identifier) || bookTitle;
  const time = epochMs(document.date);
  const block = (uid, string, heading, children = []) => ({ string, uid, heading, "create-time": time, "edit-time": time, children });

  const sections = sectionsInOrder(document);
  const digits = Math.max(2, String(sections.length).length);
  // A Roam namespace: the book's page lists its sections. Roam identifies a
  // page by its title, so the number distinguishes two sections that have the
  // same title.
  const titles = sections.map((section, at) => `${bookTitle}/${String(at + 1).padStart(digits, "0")} ${safeNoteTitle(section.title, "Chapter")}`);
  const titleOf = new Map(titles.map((title, at) => [`sec-${at + 1}`, title]));
  const links = new Links(document, (order) => `sec-${order}`);

  // Maps each anchor, as `file#anchor`, to the block it points to. The n-th
  // block a section writes is `blk-n`. A list, quote or definition list writes
  // no block of its own, so its anchor refers to the first block inside it.
  const anchorUid = new Map();
  sections.forEach((section, at) => {
    const file = `sec-${at + 1}`;
    let written = 0;
    let pending = [];
    const land = (blocks) => {
      const uid = makeUid(docKey, file, `blk-${written++}`);
      anchorsIn(blocks, pending);
      for (const id of pending) {
        if (!anchorUid.has(`${file}#${id}`)) {
          anchorUid.set(`${file}#${id}`, uid);
        }
      }
      pending = [];
    };
    const plan = (blocks) => {
      for (const b of blocks) {
        pending.push(...[b.id, ...(b.anchors ?? [])].filter(Boolean));
        if (b.type === "list") {
          b.items.forEach(plan);
        } else if (b.type === "quote") {
          plan(b.blocks);
        } else if (b.type === "definitions") {
          b.entries.forEach((entry) => (entry.type === "term" ? land([{ type: "paragraph", content: entry.content }]) : plan(entry.blocks)));
        } else {
          land([b]);
        }
      }
    };
    plan(section.blocks);
  });

  /** Returns the blocks of the section `file`, nested under their headings. */
  function sectionBlocks(section, file) {
    let written = 0;
    let extra = 0;
    const nextUid = () => makeUid(docKey, file, `blk-${written++}`);

    function inlines(content) {
      let out = "";
      for (const inline of content) {
        switch (inline.type) {
          case "text":
            out += inline.text;
            break;
          case "styled":
            out += STYLES[inline.style] + inlines(inline.content) + STYLES[inline.style];
            break;
          case "code":
            out += `\`${inline.text.replaceAll("`", "'")}\``;
            break;
          case "link":
            out += link(inline);
            break;
          case "image":
            // A Roam graph is one JSON file and cannot contain images, so an
            // image stored in the document is replaced by its description
            out += inline.source.type === "asset" ? trim(inline.alt) : `![${trim(inline.alt)}](${inline.source.url})`;
            break;
          case "line_break":
            out += "\n";
            break;
          case "math": {
            const tex = splitWhitespace(inline.tex ?? "").join(" ");
            out += tex === "" ? inline.text : `$$${tex}$$`;
            break;
          }
        }
      }
      return out;
    }

    /** Writes a link to a place in the book as a reference to its block, and a
     * link to a section as a link to its page. */
    function link({ href, content }) {
      const label = trim(inlinesText(content));
      const local = links.localize(href, file);
      if (!local.includes("://") && !local.startsWith("mailto:")) {
        const hash = local.indexOf("#");
        const target = hash === -1 ? local : local.slice(0, hash) || file;
        const anchor = hash === -1 ? "" : local.slice(hash + 1);
        const uid = anchor === "" ? undefined : anchorUid.get(`${target}#${anchor}`);
        if (uid !== undefined) {
          return label === "" ? `((${uid}))` : `[${label}](((${uid})))`;
        }
        const title = titleOf.get(target);
        if (title !== undefined) {
          return label === "" || label === title ? `[[${title}]]` : `[${label}]([[${title}]])`;
        }
      }
      return `[${label || href}](${local})`;
    }

    /** Writes Roam's table: one block per row, with each cell a child of the
     * previous cell. */
    function table(uid, caption, rows) {
      const rowBlocks = [];
      for (const row of rows) {
        let chain = null;
        for (const cell of [...row].reverse()) {
          const cellUid = makeUid(docKey, file, `cell-${++extra}`);
          const text = trim(inlines(cell.content).replaceAll("\n", " "));
          chain = block(cellUid, cell.header && text !== "" ? `**${text}**` : text, undefined, chain === null ? [] : [chain]);
        }
        if (chain !== null) {
          rowBlocks.push(chain);
        }
      }
      const label = trim(inlines(caption));
      return block(uid, label === "" ? "{{[[table]]}}" : `{{[[table]]}} ${label}`, undefined, rowBlocks);
    }

    /** Makes the first of `nodes` the parent of the rest, and prepends `prefix`
     * to its text. */
    const gathered = (nodes, prefix) => {
      const [first, ...rest] = nodes;
      first.string = prefix + first.string;
      first.children.push(...rest);
      return first;
    };

    function tree(blocks) {
      const root = [];
      // The open headings, as `[level, block]`. Each contains the blocks that
      // follow it.
      const stack = [];
      const place = (node) => (stack.length > 0 ? stack[stack.length - 1][1].children : root).push(node);
      const close = (level) => {
        while (stack.length > 0 && stack[stack.length - 1][0] >= level) {
          place(stack.pop()[1]);
        }
      };
      for (const b of blocks) {
        switch (b.type) {
          case "heading": {
            const uid = nextUid();
            close(b.level);
            stack.push([b.level, block(uid, trim(inlines(b.content).replaceAll("\n", " ")), Math.min(Math.max(b.level, 1), 3))]);
            break;
          }
          case "paragraph": {
            const uid = nextUid();
            const text = trim(inlines(b.content));
            if (text !== "") {
              place(block(uid, text));
            }
            break;
          }
          case "code": {
            const uid = nextUid();
            const text = b.text.replace(/^\n+|\n+$/g, "");
            place(block(uid, `${fence(text)}${b.language || "plain text"}\n${text}\n${fence(text)}`));
            break;
          }
          case "list":
            b.items.forEach((item, at) => {
              const nodes = tree(item);
              if (nodes.length > 0) {
                place(gathered(nodes, b.ordered ? `${b.start + at}. ` : ""));
              }
            });
            break;
          case "quote": {
            const nodes = tree(b.blocks);
            if (nodes.length > 0) {
              place(gathered(nodes, "> "));
            }
            break;
          }
          case "definitions": {
            let term = null;
            for (const entry of b.entries) {
              if (entry.type === "term") {
                if (term !== null) {
                  place(term);
                }
                term = block(nextUid(), `**${trim(inlines(entry.content))}**`);
              } else {
                const nodes = tree(entry.blocks);
                nodes.forEach(term === null ? place : (node) => term.children.push(node));
              }
            }
            if (term !== null) {
              place(term);
            }
            break;
          }
          case "table":
            place(table(nextUid(), b.caption, b.rows));
            break;
          case "rule":
            place(block(nextUid(), "---"));
            break;
        }
      }
      close(0);
      return root;
    }

    return tree(section.blocks);
  }

  // The book's page: its author and description, then its sections, nested
  const index = [];
  const { author, description } = document.details;
  if (trim(author) !== "") {
    index.push(block(makeUid(docKey, "index", "author"), `Author:: ${trim(author)}`));
  }
  if (trim(description) !== "") {
    index.push(block(makeUid(docKey, "index", "desc"), trim(description)));
  }
  let listed = 0;
  const outline = (list) =>
    list.map((section) => {
      const at = listed++;
      const uid = makeUid(docKey, "index-toc", String(at + 1));
      return block(uid, `[[${titles[at]}]]`, undefined, outline(section.sections));
    });
  index.push(block(makeUid(docKey, "index", "contents"), "Contents", 2, outline(document.sections)));
  const pages = [{ title: bookTitle, "create-time": time, "edit-time": time, children: index }];

  sections.forEach((section, at) => {
    const file = `sec-${at + 1}`;
    const { source, published } = section.attribution;
    const children = [block(makeUid(docKey, file, "prop-book"), `Book:: [[${bookTitle}]]`)];
    if (trim(source) !== "") {
      children.push(block(makeUid(docKey, file, "prop-source"), `Source:: ${trim(source)}`));
    }
    if (trim(published) !== "") {
      children.push(block(makeUid(docKey, file, "prop-published"), `Published:: ${trim(published)}`));
    }
    const failed = missingPage(document, section);
    if (failed !== undefined) {
      children.push(block(makeUid(docKey, file, "missing"), `**This page couldn't be read.** ${failed.reason}`));
    }
    children.push(...sectionBlocks(section, file));
    pages.push({ title: titles[at], "create-time": time, "edit-time": time, children });
  });

  // A block with no children omits the `children` key
  const json = JSON.stringify(pages, function (key, value) {
    return key === "children" && value.length === 0 && "uid" in this ? undefined : value;
  }, 2);
  output.write(`${safeExportStem(document.details.title)}.roam.json`, json);
}

/** The manifest for ReadKnit for Chrome: how it lists this format (see
 * README.md). */
const chrome = { group: "pkb", action: "Export Roam JSON" };

module.exports = { metadata, render, chrome };
