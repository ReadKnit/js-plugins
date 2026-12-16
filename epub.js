// EPUB 3 export plugin for ReadKnit. Writes one XHTML chapter per section,
// an EPUB 3 navigation document (`nav.xhtml`), a legacy NCX table of contents
// (`toc.ncx`), the reader stylesheet, MathML, and bundled images.
//
// Shared helpers come from the built-in plugin library
// (`require("readknit/<module>")`; see `library/`). Custom book CSS and cover
// image data are supplied by ReadKnit for Chrome via `require("readknit-chrome")`.

"use strict";

const { Links, MIME_TYPES, missingPage, published, safeExportStem, sectionsInOrder, sourceHost, trim, visitInlines } =
  require("readknit/document");
const { Html, escaped } = require("readknit/html");

const metadata = {
  id: "epub",
  name: "EPUB (.epub)",
  description: "EPUB 3 e-book with table of contents, styles, MathML, and cover.",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHBhdGggZD0iTTYgNGgxN2EzIDMgMCAwIDEgMyAzdjIxSDlhMyAzIDAgMCAxLTMtM3oiIGZpbGw9IiNmZmYiIHN0cm9rZT0iIzMzMyIgc3Ryb2tlLXdpZHRoPSIyIi8+PHBhdGggZD0iTTYgMjVhMyAzIDAgMCAxIDMtM2gxNyIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMzMzIiBzdHJva2Utd2lkdGg9IjIiLz48cGF0aCBkPSJNMTEgOWgxME0xMSAxM2g3IiBzdHJva2U9IiMyYTdhYjAiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PC9zdmc+",
  version: "0.0.3",
};

const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

const READER_CSS_PATH = "Styles/reader.css";
const BOOK_CSS_PATH = "Styles/book_stylesheet.css";
const NAV_PATH = "nav.xhtml";
const NCX_PATH = "toc.ncx";
/** Fallback body markup for a section with no content blocks. */
const BLANK_CHAPTER = "<div>This page has no content.</div>";

const READER_CSS = require("readknit/reader");

/** Supported cover image MIME types by lowercase file extension (PNG, JPEG, SVG). */
const COVER_TYPES = { png: MIME_TYPES.PNG, jpg: MIME_TYPES.JPEG, jpeg: MIME_TYPES.JPEG, svg: MIME_TYPES.SVG };

/** Wraps a cover image `{ type, data }` as an EPUB asset using the MIME type
 * corresponding to its file extension (`type`). */
function coverAsset({ type, data }) {
  const extension = type.toLowerCase();
  if (!(extension in COVER_TYPES)) {
    throw new Error(`Unsupported cover image type: ${extension}`);
  }
  return { path: `cover.${extension}`, media_type: COVER_TYPES[extension], data };
}

const chapterFile = (order) => `file-${order}.html`;
const chapterPath = (order) => `Texts/${chapterFile(order)}`;

/** Returns the display title for a section, falling back to `Section <order>`
 * when blank so every table-of-contents entry is selectable. */
const sectionLabel = (section, order) => (trim(section.title) === "" ? `Section ${order}` : section.title);

/** Builds the XHTML chapter file for `section` with its heading (`label`),
 * source attribution, optional failure notice (`failed`), rendered body
 * (`content`), and linked `stylesheets`. */
function chapterXhtml(section, label, failed, content, stylesheets) {
  const title = escaped(label);
  let head = `    <title>${title}</title>\n`;
  for (const href of stylesheets) {
    head += `    <link rel="stylesheet" type="text/css" href="${escaped(href, true)}" />\n`;
  }
  let body = `    <h1 class="title_head">${title}</h1>\n`;
  const host = sourceHost(section);
  if (host !== null) {
    body += `    <div class="source_host">Source: <a href="${escaped(section.attribution.source, true)}">${escaped(host)}</a></div>\n`;
  }
  // Author and publication date, displayed on one line.
  const credits = [];
  if (section.attribution.author !== "") {
    credits.push(`By <span class="author">${escaped(section.attribution.author)}</span>`);
  }
  const day = published(section);
  if (day !== null) {
    const text = escaped(day.text);
    credits.push(`<span class="published">Published ${day.date === null ? text : `<time datetime="${day.date}">${text}</time>`}</span>`);
  }
  if (credits.length > 0) {
    body += `    <div class="credits">${credits.join(" · ")}</div>\n`;
  }
  if (failed !== undefined) {
    body += `    <div class="failed_page"><b>This page couldn't be read.</b> ${escaped(failed.reason)}</div>\n`;
  } else {
    body += section.blocks.length === 0 ? BLANK_CHAPTER : content.blocks(section.blocks);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
    <head>
    <meta charset="utf-8" />
${head}    </head>
    <body>
${body}
    </body>
</html>`;
}

/** Builds the EPUB 3 package document (`content.opf`) containing book metadata,
 * the manifest of all bundled files (including `cover`), and the reading-order
 * spine. */
function contentOpf(document, cover) {
  const { details, date } = document;
  // EPUB requires a language tag; default to English when unspecified.
  const lang = escaped(details.lang_code || "en", true);
  const day = `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
  // EPUB 3 disallows empty creator, publisher, and date elements; omit when blank.
  let credits = "";
  if (trim(details.author) !== "") {
    credits += `    <dc:creator id="creator">${escaped(details.author)}</dc:creator>\n    <meta refines="#creator" property="role" scheme="marc:relators">aut</meta>\n`;
  }
  if (trim(details.publisher) !== "") {
    credits += `    <dc:publisher>${escaped(details.publisher)}</dc:publisher>\n`;
  }
  if (date.year > 0) {
    credits += `    <dc:date>${day}</dc:date>\n`;
  }
  const sections = sectionsInOrder(document);
  let manifest = "";
  let spine = "";
  sections.forEach((section, at) => {
    // Reading systems only render MathML in chapters declared with `properties="mathml"`.
    let hasMath = false;
    visitInlines(section.blocks, (inline) => (hasMath ||= inline.type === "math"));
    manifest += `\n\t<item id="entry-${at + 1}" href="${chapterPath(at + 1)}" media-type="application/xhtml+xml"${hasMath ? ' properties="mathml"' : ""} />`;
    spine += `\n\t<itemref idref="entry-${at + 1}" />`;
  });
  if (cover !== null) {
    manifest += `\n\t<item id="cover-image" href="${cover.path}" media-type="${cover.media_type}" properties="cover-image" />`;
  }
  for (const [id, path] of [["reader-css", READER_CSS_PATH], ["book-css", BOOK_CSS_PATH]]) {
    manifest += `\n\t<item id="${id}" href="${path}" media-type="text/css" />`;
  }
  document.assets.forEach((asset, at) => {
    manifest += `\n\t<item id="entry-${sections.length + 1 + at}" href="${asset.path}" media-type="${MIME_TYPES[asset.mime_type]}" />`;
  });
  return `<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${lang}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escaped(document.identifier)}</dc:identifier>
    <dc:title>${escaped(details.title)}</dc:title>
${credits}    <dc:language>${lang}</dc:language>
    <meta property="dcterms:modified">${day}T00:00:00Z</meta>
${cover === null ? "" : '    <meta name="cover" content="cover-image" />\n'}  </metadata>

  <manifest>
    <item id="nav" href="${NAV_PATH}" media-type="application/xhtml+xml" properties="nav" />
    <item id="ncx" href="${NCX_PATH}" media-type="application/x-dtbncx+xml" />
    ${manifest}
  </manifest>
  <spine toc="ncx">
    ${spine}
  </spine>

</package>`;
}

/** Builds the EPUB 3 navigation document (`nav.xhtml`) representing the nested
 * table of contents. */
function navXhtml(document) {
  let order = 0;
  const items = (sections, indent) => {
    const pad = "  ".repeat(indent);
    let out = "";
    for (const section of sections) {
      order += 1;
      out += `${pad}<li><a href="${chapterPath(order)}">${escaped(sectionLabel(section, order))}</a>`;
      if (section.sections.length > 0) {
        out += `\n${pad}  <ol>\n${items(section.sections, indent + 2)}${pad}  </ol>\n${pad}`;
      }
      out += "</li>\n";
    }
    return out;
  };
  const lang = escaped(document.details.lang_code || "en", true);
  const title = escaped(document.details.title);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
  <head>
    <meta charset="utf-8" />
    <title>${title}</title>
  </head>
  <body>
    <nav epub:type="toc" id="toc">
      <h1>${title}</h1>
      <ol>
${items(document.sections, 3)}      </ol>
    </nav>
  </body>
</html>`;
}

/** Builds the legacy EPUB 2 NCX table of contents (`toc.ncx`). */
function tocNcx(document) {
  let order = 0;
  // Recursively builds `<navPoint>` elements and returns `[xml, maxDepth]`.
  const navPoints = (sections, depth) => {
    let out = "";
    let deepest = depth;
    for (const section of sections) {
      order += 1;
      out += `<navPoint id="navPoint${order}" playOrder="${order}">
        <navLabel>
          <text>${escaped(sectionLabel(section, order))}</text>
        </navLabel>
        <content src="${chapterPath(order)}" />`;
      const [inner, innerDepth] = navPoints(section.sections, depth + 1);
      out += inner;
      if (section.sections.length > 0) {
        deepest = Math.max(deepest, innerDepth);
      }
      out += "\n      </navPoint>";
    }
    return [out, deepest];
  };
  const [points, depth] = navPoints(document.sections, 1);
  return `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd">
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta content="${escaped(document.identifier, true)}" name="dtb:uid"/>
    <meta content="${depth}" name="dtb:depth"/>
    <meta content="-1" name="dtb:totalPageCount"/>
    <meta content="-1" name="dtb:maxPageNumber"/>
  </head>
  <docTitle><text>${escaped(document.details.title)}</text></docTitle>
  <navMap>
    ${points}
  </navMap>
</ncx>`;
}

/** Checks whether a WebP image buffer (`data`) has an alpha channel by reading
 * its VP8X or VP8L header. Simple lossy VP8 files have no alpha channel. */
function webpHasAlpha(data) {
  const chunk = String.fromCharCode(...data.subarray(12, 16));
  if (chunk === "VP8X") {
    return (data[20] & 0x10) !== 0;
  }
  if (chunk === "VP8L") {
    return ((data[21] | (data[22] << 8) | (data[23] << 16) | (data[24] << 24)) >>> 28 & 1) === 1;
  }
  return false;
}

/** Transcodes a WebP `asset` to PNG (if transparent) or JPEG (if opaque) for
 * compatibility with older EPUB readers, updating its file extension. Returns
 * null if decoding is unavailable or fails. */
async function redrawn(asset) {
  // Keep WebP images unchanged when no browser image decoder is available.
  if (typeof createImageBitmap !== "function") {
    return null;
  }
  const blob = new Blob([asset.data], { type: "image/webp" });
  const picture = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" }).catch(() => null);
  if (!picture) {
    return null;
  }
  const canvas = new OffscreenCanvas(picture.width, picture.height);
  canvas.getContext("2d").drawImage(picture, 0, 0);
  const alpha = webpHasAlpha(asset.data);
  const drawn = await canvas.convertToBlob(alpha ? { type: "image/png" } : { type: "image/jpeg", quality: 0.9 });
  const [mime_type, extension] = alpha ? ["PNG", "png"] : ["JPEG", "jpg"];
  return { path: `${asset.path.replace(/\.webp$/, "")}.${extension}`, mime_type, data: new Uint8Array(await drawn.arrayBuffer()) };
}

async function render(given, capabilities, output) {
  // Transcode WebP assets when possible and record remapped paths so chapter
  // markup references the stored filenames.
  const moved = new Map();
  const assets = await Promise.all(given.assets.map(async (asset) => {
    const drawn = asset.mime_type === "WEBP" ? await redrawn(asset) : null;
    if (drawn) {
      moved.set(asset.path, drawn.path);
    }
    return drawn ?? asset;
  }));
  const document = { ...given, assets };
  // Extension-provided book CSS and generated cover image (`{css, cover}`).
  const settings = require("readknit-chrome");
  // Treat an empty (zero-byte) cover buffer as having no cover.
  const cover = settings.cover?.data?.length ? coverAsset(settings.cover) : null;
  const links = new Links(document, (order) => chapterFile(order));
  const stylesheets = [`../${READER_CSS_PATH}`, `../${BOOK_CSS_PATH}`];
  const chapters = sectionsInOrder(document).map((section, at) => {
    const file = chapterFile(at + 1);
    const content = new Html({
      href: (href) => links.localize(href, file),
      // EPUBs can only display bundled images, so turn remote URLs into links to
      // the external image.
      imageSrc: (source) => (source.type === "asset" ? `../${moved.get(source.path) ?? source.path}` : source.url.includes("://") ? null : source.url),
    });
    const label = sectionLabel(section, at + 1);
    return [chapterPath(at + 1), chapterXhtml(section, label, missingPage(document, section), content, stylesheets)];
  });
  // Assemble EPUB archive entries (`mimetype` must be first per the EPUB spec).
  output.zip(`${safeExportStem(document.details.title)}.epub`, [
    ["mimetype", "application/epub+zip"],
    [READER_CSS_PATH, READER_CSS],
    [BOOK_CSS_PATH, settings.css],
    ["META-INF/container.xml", CONTAINER_XML],
    ...document.assets.concat(cover ?? []).map((asset) => [asset.path, asset.data]),
    ...chapters,
    ["content.opf", contentOpf(document, cover)],
    [NAV_PATH, navXhtml(document)],
    [NCX_PATH, tocNcx(document)],
  ]);
}

/** Chrome extension manifest controlling export group and button label (see README.md). */
const chrome = { group: "reading", action: "Export EPUB" };

module.exports = { metadata, render, chrome };
