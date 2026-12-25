"use strict";

const { Links, encodeUtf8, lines, linkedAnchors, missingPage, sectionsInOrder, trim, visitInlines } = require("readknit/document");
const { Markdown, escapeText } = require("readknit/markdown");
const { noteStems, safeNoteTitle } = require("readknit/pkb");

const metadata = {
  id: "logseq",
  name: "Logseq Outliner",
  description: "Namespaced pages/*.md with property:: headers and outliner block trees. ReadKnit is not affiliated with Logseq.",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3QgeD0iMyIgeT0iMyIgd2lkdGg9IjI2IiBoZWlnaHQ9IjI2IiByeD0iNiIgZmlsbD0iIzAwMmIzNiIvPjxjaXJjbGUgY3g9IjkiIGN5PSIxMCIgcj0iMiIgZmlsbD0iIzg1YzhjOCIvPjxjaXJjbGUgY3g9IjE0IiBjeT0iMTYiIHI9IjIiIGZpbGw9IiM4NWM4YzgiLz48Y2lyY2xlIGN4PSIxNCIgY3k9IjIyIiByPSIyIiBmaWxsPSIjODVjOGM4Ii8+PHBhdGggZD0iTTEzIDEwaDExTTE4IDE2aDdNMTggMjJoNyIgc3Ryb2tlPSIjZmZmIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjwvc3ZnPg==",
  version: "0.0.4",
};

const cleanProperty = (value) => trim(value.replace(/[\n\r]/g, " "));

function deterministicUuid(docKey, file, anchor) {
  const fnv64 = (seed, parts) => {
    let h = seed;
    const mix = (byte) => {
      h = ((h ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
    };
    for (const part of parts) {
      encodeUtf8(part).forEach(mix);
      mix(0xff);
    }
    return h;
  };
  const hi = fnv64(0xcbf29ce484222325n, [docKey, file, anchor]);
  const lo = fnv64(0x84222325cbf29ce4n, [anchor, file, docKey]);
  const hex = (n, width) => n.toString(16).padStart(width, "0");
  return [
    hex(hi >> 32n, 8),
    hex((hi >> 16n) & 0xffffn, 4),
    hex((hi & 0xfffn) | 0x4000n, 4),
    hex(((lo >> 48n) & 0x3fffn) | 0x8000n, 4),
    hex(lo & 0xffffffffffffn, 12),
  ].join("-");
}

function formatBullet(depth, number, block, uuid) {
  const tabs = "\t".repeat(depth);
  const all = lines(number + block);
  if (all.length === 0) {
    return "";
  }
  if (uuid) {
    const opensWithText = !["```", "|", ">"].some((markup) => block.startsWith(markup));
    all.splice(opensWithText ? 1 : 0, 0, `id:: ${uuid}`);
  }
  const [first, ...rest] = all;
  return [`${tabs}- ${first}`, ...rest.map((line) => (line === "" ? "" : `${tabs}  ${line}`))].join("\n");
}

const namesOf = (block) => [block.id, ...(block.anchors ?? [])].filter((id) => id != null && id !== "");

function anchorsIn(block, into) {
  into.push(...namesOf(block));
  const anchor = (inline) => inline.type === "anchor" && inline.id !== "" && into.push(inline.id);
  if (block.type === "list") {
    block.items.flat().forEach((inner) => anchorsIn(inner, into));
  } else if (block.type === "quote") {
    block.blocks.forEach((inner) => anchorsIn(inner, into));
  } else if (block.type === "definitions") {
    for (const entry of block.entries) {
      if (entry.type === "term") {
        visitInlines([{ type: "paragraph", content: entry.content }], anchor);
      } else {
        entry.blocks.forEach((inner) => anchorsIn(inner, into));
      }
    }
  } else {
    visitInlines([block], anchor);
  }
}

function planBullets(blocks, baseDepth, pending, out) {
  const headings = [];
  const bullet = (depth, number, block) => {
    const anchors = pending.splice(0);
    anchorsIn(block, anchors);
    out.push({ depth, number, block, anchors });
  };
  for (const block of blocks) {
    const depth = baseDepth + headings.length;
    if (block.type === "heading") {
      while (headings.length > 0 && headings[headings.length - 1] >= block.level) {
        headings.pop();
      }
      bullet(baseDepth + headings.length, "", block);
      headings.push(block.level);
    } else if (block.type === "list") {
      pending.push(...namesOf(block));
      block.items.forEach((item, i) => {
        if (item.length > 0) {
          bullet(depth, block.ordered ? `${block.start + i}. ` : "", item[0]);
          planBullets(item.slice(1), depth + 1, pending, out);
        }
      });
    } else if (block.type === "rule") {
      anchorsIn(block, pending);
    } else {
      bullet(depth, "", block);
    }
  }
  return out;
}

function bulletMarkdown(block, links, target) {
  const [copy] = JSON.parse(JSON.stringify([block]));
  const targets = [];
  visitInlines([copy], (inline) => {
    if (inline.type === "image" && inline.source.type === "asset" && !inline.source.path.startsWith("../assets/")) {
      inline.source.path = `../assets/${inline.source.path}`;
    } else if (inline.type === "link") {
      const destination = links.target(inline.href);
      if (destination !== null) {
        const found = target(destination);
        inline.href = `logseq-ref-${targets.length}`;
        targets.push([`](${inline.href})`, `](${found})`]);
      }
    }
  });
  let md = new Markdown({ href: (href) => href, linkedAnchors: new Set() }).blocks([copy]);
  for (const [token, found] of targets) {
    md = md.replaceAll(token, () => found);
  }
  return md;
}

function render(document, capabilities, output) {
  const { details } = document;
  const bookName = safeNoteTitle(details.title, "ReadKnit Book");
  const docKey = trim(document.identifier) || bookName;
  const sections = sectionsInOrder(document);
  const stems = noteStems(sections);
  const pageNames = stems.map((stem) => `${bookName}/${stem}`);
  const files = stems.map((stem) => `pages/${bookName}___${stem}.md`);
  const links = Links.forFiles(sections, files);
  const linked = linkedAnchors(sections, links);
  const anchorUuids = new Map();
  const plans = sections.map((section, i) => {
    const bullets = planBullets(section.blocks, 0, [], []);
    for (const bullet of bullets) {
      const landing = bullet.anchors.filter((anchor) => linked[i].has(anchor));
      if (landing.length > 0) {
        bullet.uuid = deterministicUuid(docKey, files[i], landing[0]);
        for (const anchor of landing) {
          const key = `${files[i]}\n${anchor}`;
          if (!anchorUuids.has(key)) {
            anchorUuids.set(key, bullet.uuid);
          }
        }
      }
    }
    return bullets;
  });

  let root = `title:: ${cleanProperty(bookName)}\ntags:: readknit, book\n`;
  if (trim(details.author) !== "") {
    root += `author:: ${cleanProperty(details.author)}\n`;
  }
  if (trim(details.publisher) !== "") {
    root += `publisher:: ${cleanProperty(details.publisher)}\n`;
  }
  root += "\n";
  if (trim(details.description) !== "") {
    root += `${formatBullet(0, "", escapeText(trim(details.description)), null)}\n`;
  }
  root += "- ## Contents\n";
  let at = 0;
  const outline = (list, depth) => {
    for (const section of list) {
      const pageName = pageNames[at++];
      root += `${"\t".repeat(depth)}- [${escapeText(trim(section.title) || pageName)}]([[${pageName}]])\n`;
      outline(section.sections, depth + 1);
    }
  };
  outline(document.sections, 1);
  output.write(`pages/${bookName}.md`, root);

  sections.forEach((section, i) => {
    const file = files[i];
    const { attribution } = section;
    let page = `title:: ${cleanProperty(pageNames[i])}\nbook:: [[${cleanProperty(bookName)}]]\norder:: ${i + 1}\ntags:: readknit\n`;
    const author = trim(attribution.author) || trim(details.author);
    if (author !== "") {
      page += `author:: ${cleanProperty(author)}\n`;
    }
    if (trim(attribution.source) !== "") {
      page += `source:: ${cleanProperty(attribution.source)}\n`;
    }
    if (trim(attribution.published) !== "") {
      page += `published:: ${cleanProperty(attribution.published)}\n`;
    }
    page += "\n";

    const bullets = [];
    const missing = missingPage(document, section);
    if (missing !== undefined) {
      bullets.push(formatBullet(0, "", `**This page couldn't be read.** ${escapeText(missing.reason)}`, null));
    }
    const target = ({ order, file, id }) => {
      const uuid = id === null ? undefined : anchorUuids.get(`${file}\n${id}`);
      return uuid === undefined ? `[[${pageNames[order - 1]}]]` : `((${uuid}))`;
    };
    for (const { depth, number, block, uuid } of plans[i]) {
      const md = bulletMarkdown(block, links, target);
      if (number + md !== "") {
        bullets.push(formatBullet(depth, number, md, uuid));
      }
    }
    if (bullets.length > 0) {
      page += `${bullets.join("\n")}\n`;
    }
    output.write(file, page);
  });

  for (const asset of document.assets) {
    output.write(`assets/${asset.path}`, asset.data);
  }
}

const chrome = { "min-extension-version": "0.0.1", group: "pkb", action: "Export Logseq" };

module.exports = { metadata, render, chrome };
