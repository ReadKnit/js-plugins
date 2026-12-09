// EPUB, as a ReadKnit plugin: an EPUB 3 book, a chapter file per section,
// with the navigation document, the table of contents older reading systems
// read (toc.ncx), the reader stylesheet, MathML and the images.
//
// A plugin is a script that sets `module.exports` to `{metadata, render}`;
// what it shares with the extension's other formats it takes from the
// library the extension provides plugins (`require("readknit/<module>")`,
// library). `render(document, capabilities, output)` writes the
// document, as ReadKnit stores it, to `output`, as the plugin in Rust of the format does.
// The book's own CSS and its cover are the extension's, which it gives its
// plugins as a module of its own (`require("readknit-chrome")`).

"use strict";

const { Links, MIME_TYPES, missingPage, published, safeExportStem, sectionsInOrder, sourceHost, trim, visitInlines } =
  require("readknit/document");
const { Html, escaped } = require("readknit/html");

const metadata = {
  id: "epub",
  name: "EPUB (.epub)",
  description: "EPUB 3 e-book with table of contents, styles, MathML, and cover",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHBhdGggZD0iTTYgNGgxN2EzIDMgMCAwIDEgMyAzdjIxSDlhMyAzIDAgMCAxLTMtM3oiIGZpbGw9IiNmZmYiIHN0cm9rZT0iIzMzMyIgc3Ryb2tlLXdpZHRoPSIyIi8+PHBhdGggZD0iTTYgMjVhMyAzIDAgMCAxIDMtM2gxNyIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMzMzIiBzdHJva2Utd2lkdGg9IjIiLz48cGF0aCBkPSJNMTEgOWgxME0xMSAxM2g3IiBzdHJva2U9IiMyYTdhYjAiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PC9zdmc+",
  version: "0.0.1",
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
/** What a chapter says in place of content its section has none of. */
const BLANK_CHAPTER = "<div>This page has no content.</div>";

/** The stylesheet every book is read with. */
const READER_CSS = `/* The stylesheet every exported book is read with.
   It styles elements, not the source site's classes, and leaves the font
   family, size and page colours to the reader app so its own settings keep
   working. The few colours it sets (links, code and table backgrounds,
   rules) have a dark counterpart at the end of the file, used when the
   reader is in dark mode. */

html {
  color-scheme: light dark;
}

body {
  margin: 0 5%;
  line-height: 1.5;
  text-align: left;
  word-wrap: break-word;
}

/* Headings */
h1, h2, h3, h4, h5, h6 {
  line-height: 1.25;
  margin: 1.6em 0 0.6em 0;
  font-weight: bold;
  text-align: left;
  page-break-after: avoid;
  page-break-inside: avoid;
}
/* A heading that links to itself, as many sites write them, reads as a heading */
h1 a, h2 a, h3 a, h4 a, h5 a, h6 a {
  color: inherit;
  text-decoration: none;
}
h1 { font-size: 1.6em; }
h2 { font-size: 1.35em; }
h3 { font-size: 1.15em; }
h4 { font-size: 1em; }
h5 { font-size: 0.9em; }
h6 { font-size: 0.85em; font-style: italic; }

/* What the exporter puts at the top of each chapter */
h1.title_head {
  font-size: 1.8em;
  margin: 1em 0 0.3em 0;
  page-break-before: always;
}
.source_host, .credits {
  font-size: 0.8em;
  color: #666666;
  margin: 0 0 0.2em 0;
}
.credits {
  margin-bottom: 2em;
}
.failed_page {
  padding: 0.6em 0.8em;
  border-left: 3px solid #c0392b;
  background: rgba(192, 57, 43, 0.08);
}
.credits .author {
  font-style: italic;
}

/* Text */
p {
  margin: 0 0 0.9em 0;
  orphans: 2;
  widows: 2;
}
a {
  color: #1a5fb4;
  text-decoration: underline;
}
sub, sup {
  font-size: 0.75em;
  line-height: 0;
}
hr {
  border: 0;
  border-top: 1px solid #b0b0b0;
  margin: 2em 15%;
}

/* Quotes */
blockquote {
  margin: 1em 0 1em 0.5em;
  padding: 0.1em 0 0.1em 1em;
  border-left: 3px solid #b0b0b0;
  font-style: italic;
}
blockquote p {
  margin-bottom: 0.5em;
}

/* Lists */
ul, ol {
  margin: 0 0 0.9em 0;
  padding-left: 1.6em;
}
li {
  margin: 0.25em 0;
}
li p {
  margin-bottom: 0.4em;
}
ul ul, ul ol, ol ul, ol ol {
  margin-bottom: 0;
}
dt {
  font-weight: bold;
  margin-top: 0.8em;
}
dd {
  margin: 0.2em 0 0.6em 1.5em;
}

/* Code */
code, kbd, samp, tt, pre {
  font-family: "Menlo", "Consolas", "DejaVu Sans Mono", "Courier New", monospace;
  font-size: 0.85em;
}
code, samp, tt {
  background-color: #f2f2f2;
  padding: 0.05em 0.25em;
}
kbd {
  border: 1px solid #b0b0b0;
  padding: 0 0.3em;
}
pre {
  background-color: #f2f2f2;
  border-left: 3px solid #b0b0b0;
  margin: 1em 0;
  padding: 0.7em 0.9em;
  line-height: 1.35;
  text-align: left;
  white-space: pre-wrap;
  word-wrap: break-word;
}
pre code {
  background-color: transparent;
  padding: 0;
  font-size: 1em;
}

/* Images */
img {
  max-width: 100%;
  height: auto;
}
p img, div img {
  page-break-inside: avoid;
}

/* Tables */
table {
  border-collapse: collapse;
  margin: 1em 0;
  width: 100%;
  font-size: 0.9em;
}
caption {
  font-style: italic;
  margin-bottom: 0.4em;
  text-align: left;
}
th, td {
  border: 1px solid #b0b0b0;
  padding: 0.35em 0.5em;
  text-align: left;
  vertical-align: top;
}
th {
  background-color: #f2f2f2;
  font-weight: bold;
}
tr {
  page-break-inside: avoid;
}

/* Dark mode: the same roles, on a dark page */
@media (prefers-color-scheme: dark) {
  .source_host, .credits {
    color: #a0a0a0;
  }
  a {
    color: #8ab4f8;
  }
  hr {
    border-top-color: #5c5c5c;
  }
  blockquote {
    border-left-color: #5c5c5c;
  }
  code, samp, tt, pre, th {
    background-color: #2b2b2b;
  }
  pre code {
    background-color: transparent;
  }
  pre {
    border-left-color: #5c5c5c;
  }
  kbd, th, td {
    border-color: #5c5c5c;
  }
}
`;

/** The media type of a cover image, by its file extension: a PNG, JPEG or
 * SVG image. */
const COVER_TYPES = { png: MIME_TYPES.PNG, jpg: MIME_TYPES.JPEG, jpeg: MIME_TYPES.JPEG, svg: MIME_TYPES.SVG };

/** The cover image an EPUB carries, as an asset: `data`, of the image type
 * its file `extension` names. */
function coverAsset({ type, data }) {
  const extension = type.toLowerCase();
  if (!(extension in COVER_TYPES)) {
    throw new Error(`The type of the cover image: ${extension} is not supported`);
  }
  return { path: `cover.${extension}`, media_type: COVER_TYPES[extension], data };
}

const chapterFile = (order) => `file-${order}.html`;
const chapterPath = (order) => `Texts/${chapterFile(order)}`;

/** The title a section's chapter is headed and listed by: its own, or its
 * place in the book (`order`) for one that has none, which a contents entry
 * with no text could not be picked by. */
const sectionLabel = (section, order) => (trim(section.title) === "" ? `Section ${order}` : section.title);

/** The XHTML file the EPUB carries for a section: its title (`label`), where
 * it comes from, who wrote it and when it was published, then its
 * `content`; for a page the read could not get (`failed`), why.
 * `stylesheets` are linked in order. */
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
  // Who wrote it and when it was published, on one line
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

/** The package document: the book's details, every file of the package,
 * the `cover` among them, and the chapters in reading order. */
function contentOpf(document, cover) {
  const { details, date } = document;
  // A reader needs a language; a book that names none is read as English
  const lang = escaped(details.lang_code || "en", true);
  const day = `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
  // EPUB 3 has no empty author, publisher or date: one the book does not
  // know is left out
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
    // A reading system draws a chapter's MathML when the package says it has some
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

/** The navigation document an EPUB 3 reading system shows as the table of
 * contents: the sections, nested as they nest. */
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

/** The table of contents for reading systems older than EPUB 3. */
function tocNcx(document) {
  let order = 0;
  // The nav points of `sections`, and how deep they go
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

/** Whether the WebP picture `data` has transparency, as its header says:
 * the extended format's flag, or the lossless format's; the plain lossy
 * format has none. */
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

/** The WebP picture `asset` as an EPUB carries it, older readers showing
 * no WebP: redrawn by the browser, as PNG when it has transparency and as
 * JPEG otherwise, its path taking that extension; null when it can't be
 * read. */
async function redrawn(asset) {
  // Where there is no decoder to redraw it with, it is kept as it is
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
  // The images as the EPUB carries them, the content showing each where it is
  const moved = new Map();
  const assets = await Promise.all(given.assets.map(async (asset) => {
    const drawn = asset.mime_type === "WEBP" ? await redrawn(asset) : null;
    if (drawn) {
      moved.set(asset.path, drawn.path);
    }
    return drawn ?? asset;
  }));
  const document = { ...given, assets };
  // The book's CSS and the cover the extension draws of it: `{css, cover}`
  const settings = require("readknit-chrome");
  // A cover of no bytes is none, as the exporter is handed it
  const cover = settings.cover?.data?.length ? coverAsset(settings.cover) : null;
  const links = new Links(document, (order) => chapterFile(order));
  const stylesheets = [`../${READER_CSS_PATH}`, `../${BOOK_CSS_PATH}`];
  const chapters = sectionsInOrder(document).map((section, at) => {
    const file = chapterFile(at + 1);
    const content = new Html({
      href: (href) => links.localize(href, file),
      // An EPUB may only show the images it carries: any other becomes a
      // link to it
      imageSrc: (source) => (source.type === "asset" ? `../${moved.get(source.path) ?? source.path}` : source.url.includes("://") ? null : source.url),
    });
    const label = sectionLabel(section, at + 1);
    return [chapterPath(at + 1), chapterXhtml(section, label, missingPage(document, section), content, stylesheets)];
  });
  // The package laid out, in the order an epub file holds it: `mimetype` first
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

/** What ReadKnit for Chrome lists the format by (its manifest, README.md). */
const chrome = { group: "reading", action: "Export EPUB" };

module.exports = { metadata, render, chrome };
