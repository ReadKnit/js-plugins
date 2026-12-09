# ReadKnit JavaScript Plugins

This repository contains ReadKnit's ten built-in export plugins and their shared library modules. Each plugin implements the engine's plugin contract (`metadata` and `render(document, capabilities, output)`); see [rknit/plugins](https://github.com/ReadKnit/rknit/blob/main/plugins/README.md) for the specification.

[ReadKnit for Chrome](https://github.com/ReadKnit/chrome-extension) bundles these plugins and checks this repository for updates so export formats can be improved or added independently of extension releases.

## Layout

- [index.json](index.json) lists the current `version`, release notes (`changes`), and every included script:
  - `plugins`: format IDs in display order, each loaded from `<id>.js`.
  - `library`: shared modules in `library/<name>.js`, imported by plugins as `require("readknit/<name>")`.
  - Scripts not listed in `index.json` are ignored by the extension.
- Each plugin produces the same files and filenames as its Rust counterpart in [rknit/plugins](https://github.com/ReadKnit/rknit/tree/main/plugins).

## Releases and Updates

`index.json` assigns a single semantic version to the plugin bundle and lists release notes in `changes` (newest first, each `{version, changes: ["..."]}`).

ReadKnit for Chrome checks `index.json` daily and on demand in **Settings → Plugins**, and only installs an update when the user clicks **Update**. Updates with invalid scripts or unrecognized manifest fields are rejected automatically.

When releasing changes:
- Bump `version` in `index.json` and prepend a user-facing entry to `changes`.
- Bump `metadata.version` in every modified plugin.
- Only use manifest field types supported by currently released extension versions.

## Chrome Extension Manifest

Alongside `metadata` and `render`, a plugin may export a `chrome` manifest object read only by ReadKnit for Chrome (it is not part of the engine's plugin contract):

```js
const chrome = {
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

| Field | Description |
|---|---|
| `group` | Export dialog section: `reading`, `embedding`, `pkb`, `cloud_docs`, or `plugins`. If omitted on a user-added plugin, inherits any built-in format with the same ID, or defaults to `plugins`. |
| `action` | Button label when exporting only this format (for example, `Export EPUB`). Defaults to `Export <plugin name>`. |
| `options` | User-configurable options, as an array of `{group, fields}` entries (`group` is an optional section heading). |

Each field has the shape `{name, desc, required, type}`:
- `name`: option key read by the plugin (lowercase ASCII letters, digits, and `_`, starting with a letter).
- `desc`: label displayed next to the input.
- `required`: optional boolean requiring a value before export.
- `type`: one of the supported field types below.

| Type | Constraints | Value passed to the plugin |
|---|---|---|
| `{number: {min, max, default}}` | Optional integer bounds and default | Integer within `[min, max]` |
| `{string: {minLength, maxLength, default}}` | Optional length bounds and default | String within `[minLength, maxLength]` |
| `{bool: {default}}` | Optional boolean default | `true` or `false` |
| `{tokenizer: {default}}` | Optional tokenizer preset ID (defaults to the heuristic estimate) | `{name, format, bytes}`, or `null` for the heuristic estimate |

On export, validated values are saved and passed on `require("readknit-chrome").options` keyed by `name`. Optional `number` and `string` fields with no `default` and no value are omitted; an unset `bool` without a `default` resolves to `false`, and an unset `tokenizer` resolves to `null`.

Cross-field rules (such as requiring `overlap_tokens` to be smaller than `max_tokens`) are validated by the plugin during `render`; any thrown error cancels the export and is shown to the user.

## Testing

These plugins have no build step or dependencies. To run the extension's test suite against a local checkout:

```bash
git clone https://github.com/ReadKnit/chrome-extension ../chrome-extension
git clone https://github.com/ReadKnit/rknit ../rknit
cd ../chrome-extension && scripts/fetch_engine.sh && npm test
```

To add a format, create `<id>.js` and add its ID to `plugins` in `index.json`. To add a shared module, create `library/<name>.js` and add its name to `library`.

## License

Released under the [MIT License](LICENSE).