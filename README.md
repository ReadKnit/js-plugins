# ReadKnit's plugins, in JavaScript

This repository contains ReadKnit's ten export formats and the library they share. Each format is a plugin: a script that implements the engine's plugin contract, which consists of `metadata` and `render(document, capabilities, output)` (see [rknit/plugins](https://github.com/ReadKnit/rknit/blob/main/plugins/README.md)).

[ReadKnit for Chrome](https://github.com/ReadKnit/chrome-extension) ships with these plugins. It also offers its user newer versions from this repository, together with a description of what changed, so a format can be fixed or added without a new version of the extension. See [how the extension runs plugins](https://github.com/ReadKnit/chrome-extension/blob/main/PLUGINS.md).

This repository mirrors the `js-plugins` folder of ReadKnit's workspace. Changes are made in the workspace, and each commit that touches the folder is pushed here as one commit.

- [index.json](index.json) lists the plugins and the library under one `version`:
  - `plugins` contains the ids of the formats, in the order Export lists them. The script of each id is `<id>.js`.
  - `library` contains the modules the plugins share. Each module is `library/<name>.js`, and a plugin requires it as `readknit/<name>`.
  - The extension ignores a script that the index does not list.
- Each plugin writes the same output as the Rust plugin of its format ([rknit/plugins](https://github.com/ReadKnit/rknit/tree/main/plugins)): the same files, with the same names. The extension's tests enforce this ([tests/plugins.test.mjs](https://github.com/ReadKnit/chrome-extension/blob/main/tests/plugins.test.mjs)).

## A version, and what it changes

`index.json` specifies one version for all the plugins, and lists what each version changes. `changes` is ordered latest first, and each entry is `{version, changes: [a line a user reads]}`.

The extension reads the index once a day, and when the user requests it in Settings → Plugins. It downloads no script at that point. When the index's version is later than the version in use, the extension shows its user that version and the change lines of every version since theirs.

The extension installs the new version only when the user chooses Update. It then downloads the whole commit at which it read the index: first the index, then every script the index lists. It loads each plugin with that commit's library and validates it the same way as a plugin that a user adds. If any script is not a valid plugin, or its manifest declares something that this version of the extension does not support, the extension installs nothing from the commit and keeps the plugins in use.

Therefore a change here reaches no user until the version is raised and `changes` has a line that describes the change. When a plugin changed, its own `version` is raised as well. A script here must run in every version of the extension in use: a field type that the extension does not support yet must be released in the extension first.

## A plugin's manifest for the extension

In addition to `metadata` and `render`, a script may export `chrome`: a manifest that only ReadKnit for Chrome reads. It is not part of the engine's contract, which reads only `metadata`.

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

| Field | |
|---|---|
| `group` | The group in which Export lists the format: `reading`, `embedding`, `pkb`, `cloud_docs` or `plugins`. When it is omitted, a plugin that a user adds is listed in the group of the format with the same id, or otherwise under `plugins` |
| `action` | The label of the button that exports this format alone (`Export EPUB`). When it is omitted, the label is `Export` followed by the plugin's name |
| `options` | The options the user sets for the plugin: a list of groups, each `{group, fields}`. `group` is the group's heading and is optional |

A field is `{name, desc, required, type}`. `name` is the key under which the plugin reads the field's value (lowercase letters, digits and `_`). `desc` is the label the user sees next to the field. `type` is one of:

| Type | Declares | The plugin receives |
|---|---|---|
| `{number: {min, max, default}}` | whole numbers, each optional | a whole number within that range |
| `{string: {minLength, maxLength, default}}` | each optional | text within those lengths |
| `{bool: {default}}` | | `true` or `false` |
| `{tokenizer: {default}}` | the id of a tokenizer the extension lists; when omitted, the estimate | the chosen tokenizer as `{name, format, bytes}`, downloaded by the extension, or `null` for the estimate |

Export shows a format's options below the format while it is selected. Each option is displayed according to its type, the same way for every plugin, with the value the user last set or otherwise its `default`.

On export, the extension validates each value against its field, stores it for the plugin, and passes it to the plugin during rendering: `require("readknit-chrome").options` contains each value under its field's `name`. A field that is not `required`, has no `default` and has no value set is omitted.

A plugin must check any rule between two fields (for example, an overlap smaller than a size) itself while it renders. The export fails with the error the plugin throws.

## Working on them

The plugins have no build step and nothing to install. They are tested by the extension's tests. A checkout of [chrome-extension](https://github.com/ReadKnit/chrome-extension) next to this one loads the plugins from this folder, and checks that each writes the same output as the engine's plugin of its format.

```bash
git clone https://github.com/ReadKnit/chrome-extension ../chrome-extension
```

```bash
cd ../chrome-extension && npm install && npm test
```

A new format requires a script here and its id in `index.json`. A new shared module requires a script in `library` and its name in `index.json`.

## License

Released under the [MIT License](LICENSE).
