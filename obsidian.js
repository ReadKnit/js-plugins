// An Obsidian / Foam vault, as a ReadKnit plugin. It writes `_Index.md` (the
// Map of Content) and a note per section. Each note has YAML frontmatter, links
// to other sections as `[[Note#Heading|Alias]]` or `[[Note#^block-id|Alias]]`
// wikilinks (the block a link points to is marked `^block-id`), and images
// embedded as `![[Images/...|alt]]`. The images are stored next to the notes.
//
// A plugin is a script that sets `module.exports` to `{metadata, render}`. Code
// shared with ReadKnit's other formats comes from the library that the
// extension provides to plugins (`require("readknit/<module>")`, see the
// `library` folder). The engine defines the plugin contract (`rknit-api`), and
// `rknit-wasm` declares it for TypeScript (`ReadKnitPlugin`).

"use strict";

const { Links, inlinesText, lines, missingPage, sectionsInOrder, splitWhitespace, trim, trimEnd, visitInlines } =
  require("readknit/document");
const { STYLE_MARKERS, codeSpan, escapeLineStart, escapeText, fenced, linkDestination, quoted } = require("readknit/markdown");
const { safeNoteTitle, yamlQuote } = require("readknit/pkb");

const metadata = {
  id: "obsidian",
  name: "Obsidian / Foam Vault",
  description: "YAML frontmatter, _Index.md MOC, [[Wikilinks#Heading]], and ![[Images]]. ReadKnit is not affiliated with Obsidian or Foam",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3QgeD0iNCIgeT0iMyIgd2lkdGg9IjI0IiBoZWlnaHQ9IjI2IiByeD0iMyIgZmlsbD0iI2ZmZiIgc3Ryb2tlPSIjMzMzIiBzdHJva2Utd2lkdGg9IjIiLz48cGF0aCBkPSJNMTEuNSAxMWgtMnYxMGgyTTE1IDExaC0ydjEwaDJNMjAuNSAxMWgydjEwaC0yTTE3IDExaDJ2MTBoLTIiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzJhN2FiMCIgc3Ryb2tlLXdpZHRoPSIyIiBzdHJva2UtbGluZWpvaW49InJvdW5kIi8+PC9zdmc+",
  version: "0.0.1",
};

const INDEX_STEM = "_Index";

/** Returns a heading's text as a wikilink target: without the characters that
 * have a meaning in a wikilink. */
const cleanHeadingTarget = (text) => splitWhitespace(text.replace(/[#^|[\]\n\r]/g, " ")).join(" ");

/** Converts an id into an Obsidian `^block-id`: ASCII letters, digits and `-`.
 */
const cleanBlockId = (id) =>
  [...id].map((c) => (/[A-Za-z0-9-]/.test(c) ? c : "-")).join("").replace(/^-+|-+$/g, "") || "ref";

/** Returns the anchors in `block`'s text. */
function inlineAnchors(block) {
  const ids = [];
  visitInlines([block], (inline) => inline.type === "anchor" && ids.push(inline.id));
  return ids;
}

/** Returns the blocks inside a list, quote or definition list, or null for any
 * other block. */
function nestedOf(block) {
  switch (block.type) {
    case "list":
      return block.items;
    case "quote":
      return [block.blocks];
    case "definitions":
      return block.entries.filter((entry) => entry.type === "description").map((entry) => entry.blocks);
  }
  return null;
}

/** Records how a wikilink refers to each anchor of `blocks`: by the heading's
 * text, or by `^block-id` for any other block. */
function indexAnchors(blocks, into) {
  for (const block of blocks) {
    const heading = block.type === "heading" ? cleanHeadingTarget(inlinesText(block.content)) : "";
    const nested = nestedOf(block);
    const names = [...(block.anchors ?? []), ...(block.id == null ? [] : [block.id])];
    for (const id of [...names, ...(nested === null ? inlineAnchors(block) : [])]) {
      if (id !== "" && !into.has(id)) {
        into.set(id, heading || `^${cleanBlockId(id)}`);
      }
    }
    nested?.forEach((inner) => indexAnchors(inner, into));
  }
}

function wikilink(stem, subpath, label) {
  const dest = (stem ?? "") + (subpath === null ? "" : `#${subpath}`);
  // A bracket in the alias would end the link early
  const clean = trim(label.replaceAll("|", "\\|").replace(/[\n\r[\]]/g, " "));
  return clean === "" || clean === dest ? `[[${dest}]]` : `[[${dest}|${clean}]]`;
}

/** Splits a localized URL inside the vault into the file it points to and the
 * anchor it names. Returns null for a URL outside the vault. */
function inVault(local, file) {
  if (local.includes("://") || local.startsWith("mailto:")) {
    return null;
  }
  const hash = local.indexOf("#");
  return hash === -1 ? [local, ""] : [local.slice(0, hash) || file, local.slice(hash + 1)];
}

/** Writes the blocks of the note `file` as Markdown. `linked` contains the
 * block ids that some link points to. */
function noteWriter(file, linked, { links, stems, anchors }) {
  const blocks = (list) => list.map(block).filter((text) => text !== "").join("\n\n");

  function linkedId(block) {
    if (block.type === "heading") {
      return null;
    }
    const ids = [...(block.id == null ? [] : [block.id]), ...(block.anchors ?? []), ...(nestedOf(block) === null ? inlineAnchors(block) : [])];
    const found = ids.map(cleanBlockId).find((id) => linked.has(id));
    return found ?? null;
  }

  function block(block) {
    const id = linkedId(block);
    const text = body(block);
    if (id === null || text === "") {
      return text;
    }
    // Obsidian requires the id of a code block, table, list or quote to be on a
    // line of its own
    return ["code", "table", "list", "quote"].includes(block.type) ? `${text}\n\n^${id}` : `${text} ^${id}`;
  }

  function body(block) {
    switch (block.type) {
      case "heading":
        return `${"#".repeat(Math.min(Math.max(block.level, 1), 6))} ${trim(inlines(block.content, false).replaceAll("\n", " "))}`;
      case "paragraph":
        return lines(inlines(block.content, false)).map((line) => escapeLineStart(trim(line))).join("\\\n");
      case "list":
        return list(block);
      case "quote":
        return quoted(blocks(block.blocks));
      case "code":
        return fenced(block);
      case "definitions":
        return block.entries
          .map((entry) => (entry.type === "term" ? `**${trim(inlines(entry.content, false))}**` : blocks(entry.blocks)))
          .filter((text) => text !== "")
          .join("\n\n");
      case "table":
        return [block.caption.length > 0 ? `*${trim(inlines(block.caption, false))}*` : "", table(block.rows)]
          .filter((text) => text !== "")
          .join("\n\n");
      case "rule":
        return "---";
    }
    throw new TypeError(`A block of the type ${block.type}`);
  }

  function list({ ordered, start, items }) {
    const written = items.map((item, i) => {
      const marker = ordered ? `${start + i}. ` : "- ";
      let joined = "";
      for (const inner of item) {
        const text = block(inner);
        if (text !== "") {
          // A list directly under its item's text stays tight
          joined += (joined === "" ? "" : inner.type === "list" ? "\n" : "\n\n") + text;
        }
      }
      const indent = " ".repeat(marker.length);
      return trimEnd(marker + lines(joined).map((line, n) => (n === 0 || line === "" ? line : indent + line)).join("\n"));
    });
    return written.join(written.some((item) => item.includes("\n\n")) ? "\n\n" : "\n");
  }

  function table(rows) {
    if (rows.length === 0) {
      return "";
    }
    const cells = rows.map((row) => row.map((cell) => lines(inlines(cell.content, true)).map(trim).join("<br>")));
    const width = Math.max(...cells.map((row) => row.length));
    const line = (row) => `| ${[...row, ...Array(width - row.length).fill("")].join(" | ")} |`;
    return [line(cells[0]), line(Array(width).fill("---")), ...cells.slice(1).map(line)].join("\n");
  }

  const inlines = (content, inTable) => run(content, inTable, false, "");

  /** Returns the inlines as they are written after `before`. */
  function run(content, inTable, inLink, before) {
    let out = "";
    for (const inline of content) {
      out += write(inline, inTable, inLink, before + out);
    }
    return out;
  }

  /** Returns an inline as it is written after `before`. Inside a table cell
   * (`inTable`), a pipe is escaped, including a wikilink's alias pipe. Inside a
   * link (`inLink`), a link is written as its content. */
  function write(inline, inTable, inLink, before) {
    const pipes = (text) => (inTable ? text.replaceAll("|", "\\|") : text);
    switch (inline.type) {
      case "text":
        return pipes(escapeText(inline.text));
      case "styled": {
        const [open, close] = STYLE_MARKERS[inline.style];
        return open + run(inline.content, inTable, inLink, before + open) + close;
      }
      case "code":
        return pipes(codeSpan(inline.text, before));
      case "link": {
        if (inLink) {
          return run(inline.content, inTable, true, before);
        }
        const local = links.localize(inline.href, file);
        const [target, fragment] = inVault(local, file) ?? [];
        const stem = stems.get(target);
        if (stem !== undefined) {
          const subpath = fragment === "" ? null : (anchors.get(target).get(fragment) ?? `^${cleanBlockId(fragment)}`);
          const link = wikilink(target === file ? null : stem, subpath, trim(inlinesText(inline.content)) || stem);
          return inTable ? link.replace("|", "\\|") : link;
        }
        return `[${pipes(run(inline.content, false, true, ""))}](${linkDestination(local)})`;
      }
      case "image": {
        const { source, alt } = inline;
        if (source.type === "asset" && !inLink) {
          const clean = trim(alt.replace(/[\n\r\]]/g, " "));
          return clean === "" ? `![[${source.path}]]` : `![[${source.path}${inTable ? "\\|" : "|"}${clean.replaceAll("|", " ")}]]`;
        }
        return pipes(`![${escapeText(alt)}](${linkDestination(source.type === "asset" ? source.path : source.url)})`);
      }
      case "line_break":
        return "\n";
      case "anchor":
        return "";
      case "math": {
        const tex = splitWhitespace(inline.tex ?? "").join(" ");
        const dollars = inline.display ? "$$" : "$";
        return pipes(tex === "" ? escapeText(inline.text) : `${dollars}${tex}${dollars}`);
      }
    }
    throw new TypeError(`An inline of the type ${inline.type}`);
  }

  return blocks;
}

/** Returns a note's YAML frontmatter: each field that has a value, then its
 * tags. */
function frontmatter(fields, tag) {
  let out = "---\n";
  for (const [key, value] of Object.entries(fields)) {
    if (value !== "") {
      out += `${key}: ${typeof value === "number" ? value : yamlQuote(value)}\n`;
    }
  }
  return `${out}tags:\n  - readknit\n${tag ? `  - ${tag}\n` : ""}---\n`;
}

function render(document, capabilities, output) {
  const { details } = document;
  const sections = sectionsInOrder(document);
  const digits = Math.max(2, String(sections.length).length);
  const stemList = sections.map((section, i) => `${String(i + 1).padStart(digits, "0")} ${safeNoteTitle(section.title, "Chapter")}`);
  const files = stemList.map((stem) => `${stem}.md`);
  const titleOf = (i) => trim(sections[i].title) || stemList[i];

  const links = new Links(document, (order) => files[order - 1]);
  const stems = new Map(files.map((file, i) => [file, stemList[i]]));
  const anchors = new Map(
    files.map((file, i) => {
      const found = new Map();
      indexAnchors(sections[i].blocks, found);
      return [file, found];
    }),
  );

  // The block ids that some link points to, by note. A heading needs none.
  const linked = new Map();
  sections.forEach((section, i) =>
    visitInlines(section.blocks, (inline) => {
      const [target, id] = (inline.type === "link" && inVault(links.localize(inline.href, files[i]), files[i])) || [];
      if (id && anchors.get(target)?.get(id)?.startsWith("^") !== false) {
        (linked.get(target) ?? linked.set(target, new Set()).get(target)).add(cleanBlockId(id));
      }
    }),
  );

  const vault = { links, stems, anchors };
  const book = trim(details.title);
  sections.forEach((section, i) => {
    const { attribution } = section;
    let note = frontmatter({
      title: titleOf(i),
      book,
      order: i + 1,
      author: trim(attribution.author) || trim(details.author),
      source: trim(attribution.source),
      published: trim(attribution.published),
      lang: trim(attribution.language) || trim(details.lang_code),
    });
    note += `\n# ${escapeText(titleOf(i))}\n`;
    const failed = missingPage(document, section);
    if (failed !== undefined) {
      note += `\n> [!warning] This page couldn't be read\n> ${escapeText(failed.reason)}\n`;
    }
    const body = noteWriter(files[i], linked.get(files[i]) ?? new Set(), vault)(section.blocks);
    if (body !== "") {
      note += `\n${body}\n`;
    }
    const around = [
      i > 0 && wikilink(stemList[i - 1], null, `← ${titleOf(i - 1)}`),
      wikilink(INDEX_STEM, null, "Contents"),
      i + 1 < sections.length && wikilink(stemList[i + 1], null, `${titleOf(i + 1)} →`),
    ].filter(Boolean);
    output.write(files[i], `${note}\n---\n\n${around.join(" · ")}\n`);
  });

  // `_Index.md`, the Map of Content
  const title = book || "ReadKnit Vault";
  let index = frontmatter({ title, author: trim(details.author), lang: trim(details.lang_code) }, "moc");
  index += `\n# ${escapeText(title)}\n`;
  if (trim(details.description) !== "") {
    index += `\n${escapeText(trim(details.description))}\n`;
  }
  index += "\n## Contents\n\n";
  let listed = 0;
  const contents = (list, depth) =>
    list.forEach((section) => {
      const stem = stemList[listed++];
      index += `${"  ".repeat(depth)}- ${wikilink(stem, null, trim(section.title) || stem)}\n`;
      contents(section.sections, depth + 1);
    });
  contents(document.sections, 0);
  output.write(`${INDEX_STEM}.md`, index);
  for (const asset of document.assets) {
    output.write(asset.path, asset.data);
  }
}

/** The manifest for ReadKnit for Chrome: how it lists this format (see
 * README.md). */
const chrome = { group: "pkb", action: "Export Obsidian Vault" };

module.exports = { metadata, render, chrome };
