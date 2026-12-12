// TextPack, as a ReadKnit plugin. It writes a TextBundle v2 archive
// (`.textpack`) for Bear, Ulysses, Craft, Marked 2, Zettlr and iA Writer. The
// archive contains `assets/<file>` for every image, `info.json`, and `text.md`.
// `text.md` is the whole book: its table of contents, each section's credits
// and content, and links between sections that point to their position in that
// one file.
//
// A plugin is a script that sets `module.exports` to `{metadata, render}`. Code
// shared with ReadKnit's other formats comes from the library that the
// extension provides to plugins (`require("readknit/<module>")`, see the
// `library` folder). The engine defines the plugin contract (`rknit-api`), and
// `rknit-wasm` declares it for TypeScript (`ReadKnitPlugin`).

"use strict";

const { Links, missingPage, published, safeExportStem, sectionsInOrder, sourceHost, trim, visitInlines } =
  require("readknit/document");
const { Markdown, escapeText, linkDestination } = require("readknit/markdown");

const metadata = {
  id: "textpack",
  name: "TextPack (.textpack — Bear, Ulysses, Craft)",
  description: "Single-file TextBundle v2 archive with info.json, text.md, and assets/. ReadKnit is not affiliated with Bear, Ulysses or Craft",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHBhdGggZD0iTTQgMTBsMTItNiAxMiA2djEybC0xMiA2LTEyLTZ6IiBmaWxsPSIjZmZmIiBzdHJva2U9IiMzMzMiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjxwYXRoIGQ9Ik00IDEwbDEyIDYgMTItNk0xNiAxNnYxMiIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMzMzIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48cGF0aCBkPSJNMTAgN2wxMiA2IiBzdHJva2U9IiMyYTdhZTIiIHN0cm9rZS13aWR0aD0iMiIvPjwvc3ZnPg==",
  version: "0.0.1",
};

/** Returns where a link points in `text.md`. A link to a page of the document
 * points to its section's heading, or to the anchor it names in that section.
 * `links` names each section's position `__sec_<order>__`. */
function localize(links, href) {
  const local = links.localize(href, "__textpack__");
  const section = /^__sec_(.*?)__(.*)$/s.exec(local);
  if (section === null) {
    return local;
  }
  const [, order, tail] = section;
  return tail.length > 1 && tail.startsWith("#") ? `#s${order}-${tail.slice(1)}` : `#section-${order}`;
}

/** Returns the blocks of the section at `order` as they are written in the
 * single file. Ids and anchors get the section's prefix (`s<order>-`), headings
 * are demoted below the section's heading, and images point to the archive's
 * copies (`assets`). */
function sectionBlocks(blocks, order, assets) {
  const prefixed = (id) => (id === "" ? id : `s${order}-${id}`);
  const copy = JSON.parse(JSON.stringify(blocks));
  const walk = (blocks) => {
    for (const block of blocks) {
      if (block.id != null) {
        block.id = prefixed(block.id);
      }
      block.anchors = (block.anchors ?? []).map(prefixed);
      switch (block.type) {
        case "heading":
          block.level = Math.min(Math.max(block.level + 1, 3), 6);
          break;
        case "list":
          block.items.forEach(walk);
          break;
        case "quote":
          walk(block.blocks);
          break;
        case "definitions":
          block.entries.forEach((entry) => entry.type === "description" && walk(entry.blocks));
          break;
      }
    }
  };
  walk(copy);
  visitInlines(copy, (inline) => {
    if (inline.type === "anchor") {
      inline.id = prefixed(inline.id);
    } else if (inline.type === "image" && inline.source.type === "asset" && assets.has(inline.source.path)) {
      inline.source.path = assets.get(inline.source.path);
    }
  });
  return copy;
}

/** Returns `text.md`: the book's title, credits and description, its table of
 * contents, and each section under its heading with its credits and content. */
function text(document, assets) {
  const { details } = document;
  let out = `# ${escapeText(trim(details.title) || "Untitled")}\n`;
  const meta = [trim(details.author) && `By ${escapeText(trim(details.author))}`, trim(details.publisher) && escapeText(trim(details.publisher))];
  if (meta.some(Boolean)) {
    out += `\n*${meta.filter(Boolean).join(" · ")}*\n`;
  }
  if (trim(details.description) !== "") {
    out += `\n${escapeText(trim(details.description))}\n`;
  }

  const sections = sectionsInOrder(document);
  const links = new Links(document, (order) => `__sec_${order}__`);
  // Markdown has no ids, so each anchor that a link points to is given one
  const linked = new Set();
  for (const section of sections) {
    visitInlines(section.blocks, (inline) => {
      const local = inline.type === "link" ? localize(links, inline.href) : "";
      if (local.length > 1 && local.startsWith("#")) {
        linked.add(local.slice(1));
      }
    });
  }

  const heading = (section, order) => trim(section.title) || `Section ${order}`;
  if (sections.length > 1) {
    out += "\n## Contents\n\n";
    let listed = 0;
    const contents = (list, depth) =>
      list.forEach((section) => {
        listed += 1;
        out += `${"  ".repeat(depth)}- [${escapeText(heading(section, listed))}](#section-${listed})\n`;
        contents(section.sections, depth + 1);
      });
    contents(document.sections, 0);
  }

  const markdown = new Markdown({ href: (href) => localize(links, href), linkedAnchors: linked });
  sections.forEach((section, at) => {
    const order = at + 1;
    out += `\n---\n\n## <a id="section-${order}"></a>${escapeText(heading(section, order))}\n`;
    const { author, source } = section.attribution;
    const host = sourceHost(section);
    const day = published(section);
    const credits = [
      trim(author) && `By ${escapeText(trim(author))}`,
      host !== null && `Source: [${escapeText(host)}](${linkDestination(source)})`,
      day !== null && `Published ${escapeText(day.text)}`,
    ].filter(Boolean);
    if (credits.length > 0) {
      out += `\n*${credits.join(" · ")}*\n`;
    }
    const failed = missingPage(document, section);
    if (failed !== undefined) {
      out += `\n> **This page couldn't be read.** ${escapeText(failed.reason)}\n`;
    }
    const body = markdown.blocks(sectionBlocks(section.blocks, order, assets));
    if (body !== "") {
      out += `\n${body}\n`;
    }
  });
  return out;
}

function render(document, capabilities, output) {
  // Each image is stored under its file name in assets/. A name used twice is
  // numbered.
  const entries = [];
  const assets = new Map();
  const used = new Set();
  for (const asset of document.assets) {
    const base = asset.path.slice(asset.path.lastIndexOf("/") + 1) || "image";
    const dot = base.lastIndexOf(".");
    let name = base;
    for (let n = 2; used.has(name); n += 1) {
      name = dot === -1 ? `${base}-${n}` : `${base.slice(0, dot)}-${n}${base.slice(dot)}`;
    }
    used.add(name);
    entries.push([`assets/${name}`, asset.data]);
    assets.set(asset.path, `assets/${name}`);
  }
  const source = sectionsInOrder(document).map((section) => trim(section.attribution.source)).find((source) => source !== "");
  // The keys are in the order serde_json writes them
  const info = {
    creatorIdentifier: "org.ahmed.ReadKnit",
    ...(source === undefined ? {} : { sourceURL: source }),
    transient: false,
    type: "net.daringfireball.markdown",
    version: 2,
  };
  entries.push(["info.json", JSON.stringify(info, null, 2)], ["text.md", text(document, assets)]);
  output.zip(`${safeExportStem(document.details.title)}.textpack`, entries);
}

/** The manifest for ReadKnit for Chrome: how it lists this format (see
 * README.md). */
const chrome = { group: "pkb", action: "Export TextPack" };

module.exports = { metadata, render, chrome };
