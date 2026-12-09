# ReadKnit's plugins, in JavaScript

ReadKnit's ten export formats, each a plugin: a script written to the engine's contract ([rknit/plugins](https://github.com/ReadKnit/rknit/blob/main/plugins/README.md): its `metadata`, and `render(document, capabilities, output)`), and the library they share. [ReadKnit for Chrome](https://github.com/ReadKnit/chrome-extension) comes with them, and offers its user a later version from this repository, with what it changes, so a format is fixed or added without a new version of the extension ([how it runs them](https://github.com/ReadKnit/chrome-extension/blob/main/PLUGINS.md)).

This repository mirrors the `js-plugins` folder of ReadKnit's workspace: a change is made there, and each commit that touches the folder is pushed here as one commit.

- [index.json](index.json) lists them, under their `version`: `plugins`, the ids of the formats in the order Export lists them, each the script `<id>.js`; and `library`, the modules they share, each `library/<name>.js`, which a plugin requires as `readknit/<name>`. A script the index doesn't list is not taken.
- Each writes what the plugin in Rust of its format writes ([rknit/plugins](https://github.com/ReadKnit/rknit/tree/main/plugins)), file for file and name for name; the extension's tests hold them to it ([tests/plugins.test.mjs](https://github.com/ReadKnit/chrome-extension/blob/main/tests/plugins.test.mjs)).

## A version, and what it changes

`index.json` names the plugins' version, one for all of them, and what each version changes: `changes`, the latest first, each `{version, changes: [a line a user reads]}`. The extension reads the index once a day, and when Settings → Plugins is asked to, and downloads no script then. When the version is later than the one in use, it shows its user that version and the lines of every version since theirs, and takes it only when they choose Update: the commit the index was read at, whole, the index and then every script it lists. Each plugin is read with that commit's library, and checked as a plugin a user adds is; if one is no plugin, or its manifest declares what that version of the extension doesn't know, nothing of the commit is taken and the plugins in use stay.

So a change here reaches no one until the version is raised, with a line in `changes` for what it does; each plugin's own `version` is raised with it when the plugin changed. A script here must run in every version of the extension in use: a field type the extension doesn't have yet goes out with the extension first.

## A plugin's manifest for the extension

Beside `metadata` and `render`, a script may export `chrome`: what it says of itself to ReadKnit for Chrome alone. It is no part of the engine's contract, which reads `metadata` and nothing else.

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
| `group` | The group Export lists the format in: `reading`, `embedding`, `pkb`, `cloud_docs` or `plugins`. Without one, a plugin a user adds is listed where the format of its id is, else under `plugins` |
| `action` | What the button says that exports the format alone (`Export EPUB`); without one, `Export` and the plugin's name |
| `options` | The options the user sets for the plugin: a list of groups, each `{group, fields}`, `group` its heading, which may be left out |

A field is `{name, desc, required, type}`: `name` is what the plugin reads its value by (lowercase letters, digits and `_`), `desc` what the user reads beside it, and `type` one of:

| Type | Declares | The plugin is handed |
|---|---|---|
| `{number: {min, max, default}}` | whole numbers, each optional | a whole number within them |
| `{string: {minLength, maxLength, default}}` | each optional | text of that length |
| `{bool: {default}}` | | `true` or `false` |
| `{tokenizer: {default}}` | the id of one the extension lists; the estimate without one | the tokenizer chosen, `{name, format, bytes}`, downloaded by the extension, or `null` for the estimate |

Export shows a format's options under it while it is chosen, each as its type is shown for every plugin, with what the user last set, else its `default`. What is set is checked against the field when it is exported with, kept by the extension for the plugin, and handed to it as it renders: `require("readknit-chrome").options`, each value by its field's `name`. A field that is not `required`, with no `default` and nothing set, is left out. A rule between two fields (an overlap smaller than a size) is the plugin's to check as it renders; what it throws is what the export fails with.

## Working on them

The plugins have no build and nothing to install. Their tests are the extension's: a checkout of [chrome-extension](https://github.com/ReadKnit/chrome-extension) beside this one takes the plugins from this folder, and holds each to what the engine's plugin of its format writes.

```bash
git clone https://github.com/ReadKnit/chrome-extension ../chrome-extension
```

```bash
cd ../chrome-extension && npm install && npm test
```

A new format is a script here and its id in `index.json`; a module the plugins share is a script in `library` and its name in `index.json`.

## License

[MIT](LICENSE). The plugins hold no code of another's: [NOTICE.md](NOTICE.md). The license covers ReadKnit's code and nothing it fetches: [ReadKnit's legal page](https://github.com/ReadKnit/rknit/blob/main/LEGAL.md) says whose the pages are, what is the user's to answer for, and where a complaint goes.
