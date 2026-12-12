// Notion's "Markdown & CSV" import, as a ReadKnit plugin. It writes a
// `.notion.zip` in which `<Book>.md` lists the sections. Each section is a
// subpage in its parent's folder (`<Book>/<NN> <Chapter>/<MM> <Sub>.md`), and
// `Chapters.csv` is a database of the pages. Links are relative to the page
// that contains them. There are no raw `<a id>` tags, because Notion displays
// them as text. Math is written between `$$`, which Notion's KaTeX parses.
//
// A plugin is a script that sets `module.exports` to `{metadata, render}`. Code
// shared with ReadKnit's other formats comes from the library that the
// extension provides to plugins (`require("readknit/<module>")`, see the
// `library` folder). The engine defines the plugin contract (`rknit-api`), and
// `rknit-wasm` declares it for TypeScript (`ReadKnitPlugin`).

"use strict";

const { Links, missingPage, published, safeExportStem, sectionsInOrder, sourceHost, splitWhitespace, trim, visitInlines } =
  require("readknit/document");
const { Markdown, escapeText, linkDestination } = require("readknit/markdown");
const { safeNoteTitle } = require("readknit/pkb");

const metadata = {
  id: "notion",
  name: "Notion Import (.notion.zip)",
  description: "Nested subpage folders, Chapters.csv database, and $$tex$$ equations. ReadKnit is not affiliated with Notion",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3QgeD0iOSIgeT0iMyIgd2lkdGg9IjE4IiBoZWlnaHQ9IjIyIiByeD0iMiIgZmlsbD0iI2ZmZiIgc3Ryb2tlPSIjMzMzIiBzdHJva2Utd2lkdGg9IjIiLz48cmVjdCB4PSI1IiB5PSI4IiB3aWR0aD0iMTgiIGhlaWdodD0iMjEiIHJ4PSIyIiBmaWxsPSIjZmZmIiBzdHJva2U9IiMzMzMiIHN0cm9rZS13aWR0aD0iMiIvPjxwYXRoIGQ9Ik05IDE0aDEwTTkgMThoMTBNOSAyMmg2IiBzdHJva2U9IiMyYTdhYjAiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PC9zdmc+",
  version: "0.0.1",
};

const csvEscape = (field) => {
  const clean = field.replace(/[\r\n]/g, " ");
  return /[,"]/.test(clean) ? `"${clean.replaceAll('"', '""')}"` : clean;
};

/** Returns the POSIX path from the folder of `fromFile` to `toPath`. */
function relativePath(fromFile, toPath) {
  const from = fromFile.split("/").slice(0, -1);
  const to = toPath.split("/");
  let common = 0;
  while (common < from.length && common + 1 < to.length && from[common] === to[common]) {
    common += 1;
  }
  return [...Array(from.length - common).fill(".."), ...to.slice(common)].join("/");
}

/** Returns the Markdown of a section's blocks for the file `file`. A document
 * image is relative to the file, there is no `<a id>` (Notion displays it as
 * text), and math is between `$$` for Notion's KaTeX. The math is inserted
 * last, so that nothing alters its TeX. */
function notionMarkdown(blocks, file, book, links) {
  const copy = JSON.parse(JSON.stringify(blocks));
  const math = [];
  visitInlines(copy, (inline) => {
    if (inline.type === "image" && inline.source.type === "asset") {
      inline.source.path = relativePath(file, `${book}/${inline.source.path}`);
    } else if (inline.type === "math") {
      const tex = splitWhitespace(inline.tex ?? "").join(" ");
      let text = inline.text;
      if (tex !== "") {
        text = `NOTIONMATH${math.length}END`;
        math.push([text, inline.display ? `$$\n${tex}\n$$` : `$$${tex}$$`]);
      }
      Object.keys(inline).forEach((key) => delete inline[key]);
      Object.assign(inline, { type: "text", text });
    }
  });
  // A link to a page of the book points to that page, because Notion does not
  // follow an anchor into another page. Any other link is unchanged.
  const href = (address) => {
    const target = links.target(address);
    if (target === null) {
      return address;
    }
    return target.file === file && target.id !== null ? `#${target.id}` : relativePath(file, target.file);
  };
  let md = new Markdown({ href, linkedAnchors: new Set() }).blocks(copy);
  for (const [sentinel, expression] of math) {
    md = md.replaceAll(sentinel, () => expression);
  }
  return md;
}

function render(document, capabilities, output) {
  const { details } = document;
  const book = safeNoteTitle(details.title, "ReadKnit Book");
  const sections = sectionsInOrder(document);
  const digits = Math.max(2, String(sections.length).length);

  // Each section's page, in the folder of its parent section
  const files = [];
  const paths = (list, folder) =>
    list.forEach((section) => {
      const stem = `${String(files.length + 1).padStart(digits, "0")} ${safeNoteTitle(section.title, "Chapter")}`;
      files.push(`${folder}/${stem}.md`);
      paths(section.sections, `${folder}/${stem}`);
    });
  paths(document.sections, book);
  const links = new Links(document, (order) => files[order - 1]);

  const title = trim(details.title) || book;
  let root = `# ${escapeText(title)}\n`;
  const meta = [trim(details.author) && `By ${escapeText(trim(details.author))}`, trim(details.publisher) && escapeText(trim(details.publisher))];
  if (meta.some(Boolean)) {
    root += `\n*${meta.filter(Boolean).join(" · ")}*\n`;
  }
  if (trim(details.description) !== "") {
    root += `\n${escapeText(trim(details.description))}\n`;
  }
  root += "\n## Contents\n\n";
  let listed = 0;
  const contents = (list, depth) =>
    list.forEach((section) => {
      const file = files[listed++];
      const label = trim(section.title) || `Section ${listed}`;
      root += `${"  ".repeat(depth)}- [${escapeText(label)}](${linkDestination(file)})\n`;
      contents(section.sections, depth + 1);
    });
  contents(document.sections, 0);
  const entries = [[`${book}.md`, root]];

  // `Chapters.csv`, Notion's database of the pages, then each page
  let csv = "Order,Title,Author,Published,Source,Page\n";
  sections.forEach((section, at) => {
    const { attribution } = section;
    const file = files[at];
    const heading = trim(section.title) || `Section ${at + 1}`;
    const author = trim(attribution.author) || trim(details.author);
    const fields = [heading, author, trim(attribution.published), trim(attribution.source), file].map(csvEscape);
    csv += `${[at + 1, ...fields].join(",")}\n`;

    let page = `# ${escapeText(heading)}\n`;
    const host = sourceHost(section);
    const day = published(section);
    const credits = [
      author !== "" && `By ${escapeText(author)}`,
      host !== null && `Source: [${escapeText(host)}](${linkDestination(attribution.source)})`,
      day !== null && `Published ${escapeText(day.text)}`,
    ].filter(Boolean);
    if (credits.length > 0) {
      page += `\n*${credits.join(" · ")}*\n`;
    }
    const failed = missingPage(document, section);
    if (failed !== undefined) {
      page += `\n> ⚠️ **This page couldn't be read.** ${escapeText(failed.reason)}\n`;
    }
    const body = notionMarkdown(section.blocks, file, book, links);
    if (body !== "") {
      page += `\n${body}\n`;
    }
    entries.push([file, page]);
  });
  entries.push([`${book}/Chapters.csv`, csv]);
  for (const asset of document.assets) {
    entries.push([`${book}/${asset.path}`, asset.data]);
  }
  output.zip(`${safeExportStem(details.title)}.notion.zip`, entries);
}

/** The manifest for ReadKnit for Chrome: how it lists this format (see
 * README.md). */
const chrome = { group: "cloud_docs", action: "Export Notion Zip" };

module.exports = { metadata, render, chrome };
