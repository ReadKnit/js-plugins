// Google Docs & Confluence, as a ReadKnit plugin. It writes the document as one
// self-contained HTML file with inline CSS, a linked table of contents, every
// section in reading order with anchors that do not collide, and every image
// embedded as a `data:` URI. The file opens or imports cleanly in Google Docs,
// Confluence, Word or a browser.
//
// Code shared with ReadKnit's other formats comes from the library that the
// extension provides to plugins (`require("readknit/<module>")`, see the
// `library` folder). The engine defines the plugin contract (`rknit-api`), and
// `rknit-wasm` declares it for TypeScript (`ReadKnitPlugin`).

"use strict";

const { Links, MIME_TYPES, encodeBase64, missingPage, published, safeExportStem, sectionsInOrder, sourceHost, trim, visitInlines } =
  require("readknit/document");
const { Html, escaped } = require("readknit/html");

const metadata = {
  id: "html",
  name: "Google Docs & Confluence (.html)",
  description: "Single self-contained HTML file with embedded base64 images and TOC. ReadKnit is not affiliated with Google or Atlassian",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3QgeD0iNSIgeT0iMyIgd2lkdGg9IjIyIiBoZWlnaHQ9IjI2IiByeD0iMyIgZmlsbD0iI2ZmZiIgc3Ryb2tlPSIjMzMzIiBzdHJva2Utd2lkdGg9IjIiLz48cGF0aCBkPSJNMTMgMTJsLTQgNCA0IDRNMTkgMTJsNCA0LTQgNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZTQ0ZDI2IiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjwvc3ZnPg==",
  version: "0.0.1",
};

const STYLESHEET = [
  "body { max-width: 48rem; margin: 2rem auto; padding: 0 1.25rem; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Georgia, serif; line-height: 1.65; color: #1a1a1a; }",
  "header.book-head { border-bottom: 1px solid #d8dee4; padding-bottom: 1.25rem; margin-bottom: 1.75rem; }",
  "header.book-head h1 { margin: 0 0 0.4rem; font-size: 2rem; line-height: 1.25; }",
  ".book-meta, .chapter-credits { color: #57606a; font-size: 0.92rem; margin: 0.35rem 0; }",
  "nav.book-toc { background: #f6f8fa; border: 1px solid #d8dee4; border-radius: 6px; padding: 1rem 1.25rem; margin-bottom: 2.25rem; }",
  "nav.book-toc h2 { margin: 0 0 0.6rem; font-size: 1.15rem; }",
  "nav.book-toc ol { margin: 0.25rem 0; padding-left: 1.4rem; }",
  "section.chapter { margin-top: 2.5rem; padding-top: 1.5rem; border-top: 1px solid #eaeef2; }",
  "section.chapter:first-of-type { border-top: none; padding-top: 0; }",
  "pre { background: #f6f8fa; border: 1px solid #d8dee4; border-radius: 6px; padding: 0.85rem 1rem; overflow-x: auto; font-size: 0.9rem; line-height: 1.45; }",
  "code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; }",
  "p code, li code, td code { background: #f3f4f6; padding: 0.12em 0.32em; border-radius: 4px; }",
  "table { border-collapse: collapse; width: 100%; margin: 1.1rem 0; }",
  "th, td { border: 1px solid #d0d7de; padding: 0.45rem 0.65rem; text-align: left; vertical-align: top; }",
  "th { background: #f6f8fa; font-weight: 600; }",
  "caption { caption-side: top; text-align: left; font-weight: 600; margin-bottom: 0.4rem; }",
  "blockquote { margin: 1rem 0; padding: 0.25rem 1rem; border-left: 4px solid #d0d7de; color: #374151; }",
  "img { max-width: 100%; height: auto; }",
].join("");

/** Returns `blocks` as section number `order` writes them. Ids and anchors are
 * prefixed with the section, so that they do not collide with another
 * section's. Headings are demoted below the chapter title. */
function prefixBlocks(blocks, order) {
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
          // The book title is h1 and a chapter title is h2, so the chapter's
          // headings start at h3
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
    }
  });
  return copy;
}

/** Rewrites a link to a page of the document so that it points to that page's
 * section, including the anchor, under the anchor's prefixed name in that
 * section. */
function localizeSingleHtmlHref(links, href) {
  const localized = links.localize(href, "__standalone__");
  const section = /^__sec_([^]*?)__([^]*)$/.exec(localized);
  if (section === null) {
    return localized;
  }
  const anchor = section[2].startsWith("#") ? section[2].slice(1) : "";
  return anchor === "" ? `#section-${section[1]}` : `#s${section[1]}-${anchor}`;
}

function render(document, capabilities, output) {
  const { details } = document;
  const assets = new Map(document.assets.map((asset) => [asset.path, `data:${MIME_TYPES[asset.mime_type]};base64,${encodeBase64(asset.data)}`]));
  const links = new Links(document, (order) => `__sec_${order}__`);
  const sections = sectionsInOrder(document);
  const label = (section, order) => trim(section.title) || `Section ${order}`;

  const [lang, stated, author, description] = [details.lang_code, details.title, details.author, details.description].map(trim);
  const title = escaped(stated || "Untitled");
  let out = `<!DOCTYPE html>\n<html${lang === "" ? "" : ` lang="${escaped(lang, true)}"`}>\n<head>\n<meta charset="utf-8" />\n`;
  out += `<meta name="viewport" content="width=device-width, initial-scale=1" />\n<title>${title}</title>\n`;
  if (author !== "") {
    out += `<meta name="author" content="${escaped(author, true)}" />\n`;
  }
  if (description !== "") {
    out += `<meta name="description" content="${escaped(description, true)}" />\n`;
  }
  out += `<style>${STYLESHEET}</style>\n</head>\n<body>\n<header class="book-head">\n<h1>${title}</h1>\n`;
  const meta = [author && `By ${author}`, trim(details.publisher)].filter((part) => part !== "");
  if (meta.length > 0) {
    out += `<p class="book-meta">${meta.map((part) => escaped(part)).join(" · ")}</p>\n`;
  }
  if (description !== "") {
    out += `<p>${escaped(description)}</p>\n`;
  }
  out += "</header>\n";

  if (sections.length > 1) {
    let order = 0;
    const toc = (list) =>
      `<ol>\n${list
        .map((section) => {
          order += 1;
          const item = `<li><a href="#section-${order}">${escaped(label(section, order))}</a>`;
          return `${item}${section.sections.length === 0 ? "" : `\n${toc(section.sections)}`}</li>\n`;
        })
        .join("")}</ol>\n`;
    out += `<nav class="book-toc" id="contents">\n<h2>Contents</h2>\n${toc(document.sections)}</nav>\n`;
  }

  out += "<main>\n";
  sections.forEach((section, at) => {
    const order = at + 1;
    out += `<section class="chapter" id="section-${order}">\n<h2>${escaped(label(section, order))}</h2>\n`;
    const host = sourceHost(section);
    const day = published(section);
    const credits = [
      trim(section.attribution.author) && `By ${escaped(trim(section.attribution.author))}`,
      host !== null && `Source: <a href="${escaped(section.attribution.source, true)}">${escaped(host)}</a>`,
      day !== null && `Published ${escaped(day.text)}`,
    ].filter(Boolean);
    if (credits.length > 0) {
      out += `<p class="chapter-credits">${credits.join(" · ")}</p>\n`;
    }
    const failed = missingPage(document, section);
    if (failed !== undefined) {
      out += `<blockquote><p><strong>This page couldn't be read.</strong> ${escaped(failed.reason)}</p></blockquote>\n`;
    }
    const body = new Html({
      href: (href) => localizeSingleHtmlHref(links, href),
      imageSrc: (source) => (source.type === "asset" ? assets.get(source.path) ?? null : source.url),
    }).blocks(prefixBlocks(section.blocks, order));
    out += `${body === "" ? "" : `${body}\n`}</section>\n`;
  });
  out += "</main>\n</body>\n</html>\n";
  output.write(`${safeExportStem(details.title)}.html`, out);
}

/** The manifest for ReadKnit for Chrome: how it lists this format (see
 * README.md). */
const chrome = { group: "cloud_docs", action: "Export HTML" };

module.exports = { metadata, render, chrome };
