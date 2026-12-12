// GitHub Markdown, as a ReadKnit plugin. It writes a document as a folder of
// Markdown files: `README.md` with the table of contents, one file per section
// in reading order with links to the previous and next sections, and the images
// at the paths the document stores them under.
//
// A plugin is a script that sets `module.exports` to `{metadata, render}`. Code
// shared with ReadKnit's other formats comes from the library that the
// extension provides to plugins (`require("readknit/<module>")`, see the
// `library` folder). The engine defines the plugin contract (`rknit-api`), and
// `rknit-wasm` declares it for TypeScript (`ReadKnitPlugin`).

"use strict";

const { Links, missingPage, published, sectionsInOrder, slug, sourceHost, trim, visitInlines } = require("readknit/document");
const { Markdown, escapeText, linkDestination } = require("readknit/markdown");

const metadata = {
  id: "markdown",
  name: "GitHub Markdown",
  description: "Linked GFM files per chapter with README.md and local images. ReadKnit is not affiliated with GitHub",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3QgeD0iMiIgeT0iNyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjE4IiByeD0iMyIgZmlsbD0iI2ZmZiIgc3Ryb2tlPSIjMzMzIiBzdHJva2Utd2lkdGg9IjIiLz48cGF0aCBkPSJNNyAyMVYxMWw0IDUgNC01djEwTTIyIDExdjlNMTguNSAxN2wzLjUgNCAzLjUtNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMzMzIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48L3N2Zz4=",
  version: "0.0.1",
};

/** The book's first file: its details and its table of contents. */
const INDEX_FILE = "README.md";

const link = (text, destination) => `[${escapeText(text)}](${linkDestination(destination)})`;

/** Returns the title used to list and head a section: its own title, or its
 * position in the book when it has none, because a link without text cannot be
 * selected. */
const sectionLabel = (section, at) => (trim(section.title) === "" ? `Section ${at + 1}` : section.title);

/** Returns a section's file: its title (`label`), its credits (author, source
 * and publication date), then its content. For a page that could not be read
 * (`failed`), the file states the reason. */
function sectionFile(section, label, failed, file, links, linked) {
  let out = `# ${escapeText(label)}\n`;
  const host = sourceHost(section);
  const day = published(section);
  const credits = [
    section.attribution.author !== "" && `By ${escapeText(section.attribution.author)}`,
    host !== null && `Source: ${link(host, section.attribution.source)}`,
    day !== null && `Published ${escapeText(day.text)}`,
  ].filter(Boolean);
  if (credits.length > 0) {
    out += `\n*${credits.join(" · ")}*\n`;
  }
  if (failed !== undefined) {
    out += `\n> **This page couldn't be read.** ${escapeText(failed.reason)}\n`;
  }
  const content = new Markdown({ href: (href) => links.localize(href, file), linkedAnchors: linked }).blocks(section.blocks);
  if (content !== "") {
    out += `\n${content}\n`;
  }
  return out;
}

/** Returns `README.md`: the book's details and its sections in reading order,
 * each listed by its label and linked to its file. */
function index(document, files, labels) {
  const { title, author, description } = document.details;
  let out = `# ${escapeText(title)}\n`;
  if (author !== "") {
    out += `\n*By ${escapeText(author)}*\n`;
  }
  if (description !== "") {
    out += `\n${escapeText(description)}\n`;
  }
  out += "\n## Contents\n\n";
  let next = 0;
  const contents = (sections, depth) =>
    sections.forEach((section) => {
      out += `${"  ".repeat(depth)}- ${link(labels[next] ?? "", files[next] ?? "")}\n`;
      next += 1;
      contents(section.sections, depth + 1);
    });
  contents(document.sections, 0);
  return out;
}

/** Returns each section's file name in the Markdown folder, in reading order:
 * its zero-padded position and its title's slug ("03-title.md"). */
function sectionFiles(sections) {
  const digits = Math.max(2, String(sections.length).length);
  return sections.map((section, at) => `${String(at + 1).padStart(digits, "0")}-${slug(section.title)}.md`);
}

function render(document, capabilities, output) {
  const sections = sectionsInOrder(document);
  const files = sectionFiles(sections);
  const labels = sections.map(sectionLabel);
  const links = new Links(document, (order) => files[order - 1]);

  // Markdown has no ids, so each anchor that a link points to is given one
  const linked = new Map();
  sections.forEach((section, at) =>
    visitInlines(section.blocks, (inline) => {
      if (inline.type !== "link") {
        return;
      }
      const local = links.localize(inline.href, files[at]);
      const hash = local.indexOf("#");
      const [target, id] = [local.slice(0, hash), local.slice(hash + 1)];
      if (hash !== -1 && id !== "" && !target.includes("://")) {
        const file = target === "" ? files[at] : target;
        linked.set(file, (linked.get(file) ?? new Set()).add(id));
      }
    }),
  );

  sections.forEach((section, at) => {
    const file = files[at];
    const navigation = [
      at > 0 && link(`← ${labels[at - 1]}`, files[at - 1]),
      link("Contents", INDEX_FILE),
      at + 1 < sections.length && link(`${labels[at + 1]} →`, files[at + 1]),
    ].filter(Boolean);
    const markdown = sectionFile(section, labels[at], missingPage(document, section), file, links, linked.get(file) ?? new Set());
    output.write(file, `${markdown}\n---\n\n${navigation.join(" · ")}\n`);
  });
  output.write(INDEX_FILE, index(document, files, labels));
  for (const asset of document.assets) {
    output.write(asset.path, asset.data);
  }
}

/** The manifest for ReadKnit for Chrome: how it lists this format (see
 * README.md). */
const chrome = { group: "reading", action: "Export Markdown" };

module.exports = { metadata, render, chrome };
