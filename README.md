# ReadKnit JavaScript Plugins

The ten export formats ReadKnit for Chrome ships, and the shared modules they use. [ReadKnit for Chrome](https://github.com/ReadKnit/chrome-extension) bundles this repository and can install a newer copy from it when you click **Update** in **Settings → Plugins**. A plugin is a plain script. It has no build step and no package dependencies.

## Change a format

1. Edit `<id>.js`, or add a new file and append its id to `plugins` in [index.json](index.json). A shared helper goes in `library/<name>.js` and its name goes in `library` in `index.json`. Scripts left out of `index.json` are ignored.
2. Bump `version` in `index.json` and prepend a `{version, changes: ["..."]}` entry. `changes` is newest first. Bump `metadata.version` in every plugin you edited.
3. Load the script in the extension to see the files it writes. **Settings → Plugins** accepts a local `.js` file. To try a change to a built-in format, clone this repository next to [ReadKnit/chrome-extension](https://github.com/ReadKnit/chrome-extension) and run `npm run plugins` there. That command copies this directory into the extension when it is at `../js-plugins`.

The extension's plugin test compares these scripts with saved export digests. It lives in the chrome-extension repository and reads fixture pages from the engine repository. You do not need that test to see what a plugin writes.

### Extension compatibility

The `min-extension-version` field in [index.json](index.json) applies to the entire collection. Set it to the oldest supported ReadKnit extension version in `major.minor.patch` form. Raise it when a plugin or shared helper needs a newer extension feature. Extensions that support this check skip incompatible updates and accept older indexes without the field.

## A plugin

A plugin runs in a wrapper that provides `module`, `exports`, and `require`. It has no `import`, no DOM, and no network access of its own. Export `metadata` and `render`.

```js
const metadata = {
  id: "outline",
  name: "Outline",
  description: "Nested section titles exported as plain text.",
  version: "1.0.0",
};

function render(document, capabilities, output) {
  const lines = (sections, depth) =>
    sections.flatMap((section) => ["  ".repeat(depth) + section.title, ...lines(section.sections, depth + 1)]);
  output.write("outline.txt", lines(document.sections, 0).join("\n") + "\n");
}

module.exports = { metadata, render };
```

[markdown.js](markdown.js) is a complete built-in format. Start from it, or from a smaller one such as [jsonl.js](jsonl.js), when the outline is too small for what you are adding.

### Metadata

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Lowercase ASCII letters, digits, and `-`, starting with a letter. The file is `<id>.js`. |
| `name` | yes | Short name shown in the export dialog. |
| `description` | yes | One or two sentences. |
| `version` | yes | Your version string. Bump it when the plugin's output changes. |
| `icon` | no | SVG or PNG, as a Base64 `data:` URI. |
| `approved_deps` | no | Extra files the user must approve before export. Each entry is `{id, dependency: {asset_download: {asset_type, source}}}`. `asset_type` is `media`, `json`, or `text`. `source` is `{url}`, `{user_selected_url}`, or `{options_from_website}`. URLs use `https://`. `http://` is allowed only for `localhost`, `127.0.0.1`, and `[::1]`. |

`render(document, capabilities, output)` receives the book and writes the export.

- `capabilities.downloader(id)` returns `{download()}` for an approved dependency's bytes. `id` is the entry's `id` in `approved_deps`.
- `output.write(path, data)` writes a UTF-8 string or a byte array. A single file whose path contains no `/` is saved under that name. Several files, or any nested path, are packed into one `.zip`.
- `output.zip(path, files)` writes a zip yourself. `files` is an array of `{path, data}` in the order they should appear.
- Throw an `Error` to cancel the export. The extension shows the message.

### The document

`document` is the book. It is plain data.

| Field | Meaning |
| --- | --- |
| `details` | `{title, author, publisher, description, lang_code}`. Empty string when unknown. `lang_code` is a BCP 47 tag such as `en`. |
| `identifier` | Stable id for formats that need one, such as EPUB. |
| `date` | `{day, month, year}` the book was created. Zeros when unknown. |
| `sections` | Top-level sections in reading order. |
| `assets` | Images referenced by the book: `{path, mime_type, data}`. `path` uses forward slashes (`Images/chart.png`). `mime_type` is `PNG`, `JPEG`, `SVG`, `GIF`, or `WEBP`. `data` is the file bytes. |
| `missing` | Pages and images that failed to download: `{address, kind, reason}`. `kind` is `page` or `image`. A failed page still has a placeholder section so the book stays in order. |
| `reserved` | Sites that asked not to be used for AI training: `{site, file}`. `file` is `robots.txt` or `tdmrep.json`. |

A section is `{title, attribution, blocks, sections}`. `sections` holds its subsections in reading order. `attribution` is `{source, author, site, published, description, language}`, each an empty string when unknown. `source` is the page URL. `published` is the date the page reported, ISO 8601 when the page provided one.

`blocks` are the section's own content, before its subsections. A block has an optional `id`, an `anchors` array of extra ids, and a `type`:

| `type` | Fields |
| --- | --- |
| `heading` | `level` (1–6), `content` |
| `paragraph` | `content` |
| `list` | `ordered`, `start`, `items` (each item is an array of blocks) |
| `quote` | `blocks` |
| `code` | `language` (empty when unset), `text` |
| `definitions` | `entries`: `{type: "term", content}` or `{type: "description", blocks}` |
| `table` | `caption`, `rows` of cells `{header, content}` |
| `rule` | none |

`content` and `caption` are inlines. An inline's `type` is:

| `type` | Fields |
| --- | --- |
| `text` | `text` |
| `styled` | `style` (`strong`, `emphasis`, `strikethrough`, `superscript`, `subscript`, `keyboard`), `content` |
| `code` | `text` |
| `link` | `href`, `content` |
| `image` | `alt`, `source`. `source.type` is `asset` (`path` into `document.assets`) or `remote` (`url`, and `smaller`, other URLs largest first). |
| `line_break` | none |
| `anchor` | `id` |
| `math` | `mathml` (the inside of `<math>`), `tex` (empty when the page had none), `text` (plain fallback), `display` (true when the formula is its own line) |

Prose whitespace is already collapsed. Code blocks and inline code keep their spaces.

## Shared modules

`require("readknit/<name>")` loads `library/<name>.js`. Each module lists its exports in `module.exports`.

| Module | Use it for |
| --- | --- |
| `document` | Reading order and labels (`sectionsInOrder`, `sectionLabel`), link targets (`Links`, `linkedAnchors`), single-file chapters (`singleFileHref`, `singleFileBlocks`), plain text, dates and filenames |
| `html` | The same blocks and inlines as XHTML (`Html`, `escaped`) |
| `markdown` | The same blocks and inlines as CommonMark with GFM tables and strikethrough (`Markdown`, `escapeText`, `linkDestination`) |
| `pkb` | Note titles and YAML strings for the knowledge-base formats (`safeNoteTitle`, `noteStems`, `yamlQuote`) |

## Chrome export dialog

The extension, and only the extension, reads an optional `chrome` object on the plugin. Put it next to `metadata` and `render`.

```js
const chrome = {
  "min-extension-version": "0.0.1",
  group: "embedding",
  action: "Export Chunks",
  options: [
    {
      group: "Passages",
      fields: [
        { name: "max_tokens", desc: "Max tokens", required: true, type: { number: { min: 1, default: 512 } } },
        { name: "title", desc: "A title for the file", required: false, type: { string: { maxLength: 80 } } },
        { name: "include_image_alt", desc: "Include image descriptions", type: { bool: { default: true } } },
      ],
    },
  ],
};

module.exports = { metadata, render, chrome };
```

| Field | Meaning |
| --- | --- |
| `min-extension-version` | Oldest ReadKnit extension version that can load this plugin, in `major.minor.patch` form. Keep the collection minimum at least as high as every plugin minimum. |
| `group` | Dialog section: `reading`, `embedding`, `pkb`, `cloud_docs`, or `plugins`. A plugin the user added inherits a built-in format with the same id, or `plugins`. |
| `action` | Button label when this is the only format (for example `Export EPUB`). Defaults to `Export <name>`. |
| `options` | `{group, fields}` sections. `group` is an optional heading. |

A field is `{name, desc, required, type}`.

- `name`: key the plugin reads. Lowercase ASCII letters, digits, and `_`, starting with a letter.
- `desc`: label beside the control.
- `required`: when true, export waits for a value.
- `type`: one of the types below.

| Type | Constraints | Value the plugin receives |
| --- | --- | --- |
| `{number: {min, max, default}}` | Optional integer bounds and default | Integer in `[min, max]` |
| `{string: {minLength, maxLength, default}}` | Optional length bounds and default | String within those lengths |
| `{bool: {default}}` | Optional default | `true` or `false` |
| `{tokenizer: {default}}` | Optional tokenizer preset id | `{name, format, bytes}`, or `null` for the heuristic estimate |

Validated values are saved and passed on `require("readknit-chrome").options`, keyed by `name`. An optional `number` or `string` with no default and no value is omitted. A `bool` with no default is `false`. A `tokenizer` with no value is `null`.

Check a rule that involves two fields inside `render` (for example `overlap_tokens` smaller than `max_tokens`). Throw to cancel and show the reason.

Use only field types the released extension already accepts. An update with an unknown field is rejected.

## License

Released under the [MIT License](LICENSE).
