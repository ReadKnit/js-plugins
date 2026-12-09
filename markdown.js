// GitHub Markdown, as a ReadKnit plugin: a document as a folder of Markdown
// files: `README.md` with its table of contents, one file per section in
// reading order with links to the one before and after, and the images
// under the paths the document keeps them at.
//
// A plugin is a script that sets `module.exports` to `{metadata, render}`;
// what it shares with ReadKnit's other formats it takes from the library
// the extension provides plugins (`require("readknit/<module>")`, library).
// The contract is the engine's (`rknit-api`), declared for TypeScript by
// `readknit-wasm` (`ReadKnitPlugin`).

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

/** The file that opens the book: its details and its table of contents. */
const INDEX_FILE = "README.md";

const link = (text, destination) => `[${escapeText(text)}](${linkDestination(destination)})`;

/** The title a section is listed and headed by: its own, or its place in
 * the book for one that has none, which a link with no text could not be
 * picked by. */
const sectionLabel = (section, at) => (trim(section.title) === "" ? `Section ${at + 1}` : section.title);

/** A section's file: its title (`label`), its credits (who wrote it, where
 * it comes from, when it was published), then its content; for a page the
 * read could not get (`failed`), why. */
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

/** `README.md`: the book's details and its sections, each listed by its
 * label and linked to its file, both in reading order. */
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

/** The file of each section in the Markdown folder, in reading order: its
 * place, zero-padded, and its title's slug ("03-title.md"). */
function sectionFiles(sections) {
  const digits = Math.max(2, String(sections.length).length);
  return sections.map((section, at) => `${String(at + 1).padStart(digits, "0")}-${slug(section.title)}.md`);
}

function render(document, capabilities, output) {
  const sections = sectionsInOrder(document);
  const files = sectionFiles(sections);
  const labels = sections.map(sectionLabel);
  const links = new Links(document, (order) => files[order - 1]);

  // Markdown has no ids: the anchors some link lands on get one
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

/** What ReadKnit for Chrome lists the format by (its manifest, README.md). */
const chrome = { group: "reading", action: "Export Markdown" };

module.exports = { metadata, render, chrome };
