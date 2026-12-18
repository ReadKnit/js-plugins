"use strict";

const { plainText, safeExportStem, sectionsInOrder } = require("readknit/document");
const { Html, imageSrcAsIs } = require("readknit/html");

const metadata = {
  id: "jsonl",
  name: "Sections JSONL (.jsonl)",
  description: "One JSON record per section with plain text, XHTML, and metadata.",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHBhdGggZD0iTTEwIDRDNyA0IDYgNSA2IDh2NWMwIDItMSAzLTMgMyAyIDAgMyAxIDMgM3Y1YzAgMyAxIDQgNCA0TTIyIDRjMyAwIDQgMSA0IDR2NWMwIDIgMSAzIDMgMy0yIDAtMyAxLTMgM3Y1YzAgMy0xIDQtNCA0IiBmaWxsPSJub25lIiBzdHJva2U9IiMzMzMiIHN0cm9rZS13aWR0aD0iMiIvPjxwYXRoIGQ9Ik0xMiAxMWg4TTEyIDE2aDhNMTIgMjFoOCIgc3Ryb2tlPSIjMmE3YWMwIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjwvc3ZnPg==",
  version: "0.0.3",
};

function render(document, capabilities, output) {
  const html = new Html({ href: (href) => href, imageSrc: imageSrcAsIs });
  const { title, author } = document.details;
  const lines = sectionsInOrder(document).map((section, at) =>
    JSON.stringify({
      book_author: author,
      book_title: title,
      by_line: section.attribution.author,
      display_order: at + 1,
      html: html.blocks(section.blocks),
      published: section.attribution.published,
      source_url: section.attribution.source,
      text: plainText(section.blocks),
      title: section.title,
    }),
  );
  output.write(`${safeExportStem(title)}.jsonl`, lines.map((line) => `${line}\n`).join(""));
}

const chrome = { "min-extension-version": "0.0.1", group: "embedding", action: "Export JSONL" };

module.exports = { metadata, render, chrome };
