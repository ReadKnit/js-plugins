// Embedding Chunks, as a ReadKnit plugin. It writes the document as passages
// for an embedding model: one JSON record per line, each within the model's
// token budget. It walks the sections and their blocks instead of their text. A
// passage:
// - carries its heading path,
// - never ends on a heading,
// - keeps a table, a code block, a list item or a definition whole when it
//   fits,
// - repeats a table's header and a code block's fence when it splits one,
// - overlaps the previous passage,
// - cites its source, its anchor and its images.
//
// Tokens are counted with the tokenizer the user chose. The extension passes it
// to the plugin with the other options the plugin declares
// (`require("readknit-chrome").options`). It is a HuggingFace tokenizer.json
// (interpreted here the way HuggingFace's tokenizers library interprets BPE,
// WordPiece and Unigram models), a .tiktoken file, or nothing, in which case
// tokens are estimated. Code shared with the extension's other formats comes
// from the library that the extension provides to plugins
// (`require("readknit/<module>")`, see the `library` folder).

"use strict";

const {
  anchorId,
  decodeBase64,
  decodeUtf8Lossy,
  encodeUtf8,
  inlinesText,
  isAlphanumeric,
  isWhitespace,
  lines,
  plainText,
  safeExportStem,
  splitWhitespace,
  trim,
  trimEnd,
  trimStart,
  visitInlines,
} = require("readknit/document");
const { Markdown, escapeText, fence: fenceOf, quoted } = require("readknit/markdown");
const { imageSrcAsIs } = require("readknit/html");

const metadata = {
  id: "chunks",
  name: "Embedding Chunks (.chunks.jsonl)",
  description: "AST-aware token-budgeted passages with citations and image descriptions",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3QgeD0iNCIgeT0iNCIgd2lkdGg9IjI0IiBoZWlnaHQ9IjciIHJ4PSIyIiBmaWxsPSIjNGE3YmQwIi8+PHJlY3QgeD0iNCIgeT0iMTMiIHdpZHRoPSIyNCIgaGVpZ2h0PSI3IiByeD0iMiIgZmlsbD0iIzZiOTVkYyIvPjxyZWN0IHg9IjQiIHk9IjIyIiB3aWR0aD0iMTYiIGhlaWdodD0iNyIgcng9IjIiIGZpbGw9IiM5YWI2ZTgiLz48L3N2Zz4=",
  version: "0.0.1",
};

/** Returns the chunking settings the user chose. These are the options this
 * plugin declares (`chrome.options`), as the extension provides them
 * (`require("readknit-chrome").options`):
 * - `max_tokens`: the maximum number of tokens in a passage.
 * - `overlap_tokens`: the maximum number of tokens it repeats from the end of
 *   the previous passage.
 * - `prepend_heading_path`: whether it starts with its heading path.
 * - `include_image_alt`: whether its text includes image descriptions.
 * - `tokenizer`: the tokenizer it counts with, `{name, format, bytes}`, or null
 *   for the estimate. */
function chunkConfig() {
  const config = require("readknit-chrome").options;
  if (config.max_tokens === 0) throw new Error("Chunk max_tokens must be at least 1");
  if (config.overlap_tokens >= config.max_tokens) {
    throw new Error(`Chunk overlap_tokens (${config.overlap_tokens}) must be smaller than max_tokens (${config.max_tokens})`);
  }
  return config;
}

// Character classes as the tokenizer defines them (`c` is one character, or
// empty)
const is = (pattern) => (c = "") => pattern.test(c);
const isAlpha = is(/\p{Alphabetic}/u);
const isNumber = is(/\p{N}/u);
const isCjk = is(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\u{20000}-\u{2ebff}]/u);

const trimNewlines = (text) => text.replace(/^\n+|\n+$/g, "");
const asciiLower = (text) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());
/** Returns whether `path` ends with `title`, ignoring ASCII case. */
const endsIn = (path, title) => path.length > 0 && asciiLower(path[path.length - 1]) === asciiLower(title);

/** Returns the start offset of each character of `text`, followed by the end of
 * the text. */
function boundaries(text) {
  const out = [];
  for (let i = 0; i < text.length; i += text.codePointAt(i) > 0xffff ? 2 : 1) out.push(i);
  out.push(text.length);
  return out;
}

/** Returns the 64-bit FNV-1a digest of `text`'s UTF-8 bytes, in hex. */
function fnv1a(text) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of encodeUtf8(text)) hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return hash.toString(16).padStart(16, "0");
}

// ---------------------------------------------------------------------------
// The tokenizer: a HuggingFace tokenizer.json

/** Splits `text` into pieces the way cl100k and GPT-2 do before merging: a
 * contraction, a word with the character before it, up to three digits, a run
 * of symbols, or a run of white space (which leaves the following word its
 * space). */
function bytePieces(text) {
  const pieces = [];
  const at = (j) => (j < text.length ? String.fromCodePoint(text.codePointAt(j)) : "");
  const run = (j, test) => {
    while (j < text.length && test(at(j))) j += at(j).length;
    return j;
  };
  for (let i = 0; i < text.length; ) {
    const contraction = /^'(?:re|ve|ll|RE|VE|LL|[stmdSTMD])/.exec(text.slice(i, i + 3));
    const first = at(i);
    const next = i + first.length;
    let end;
    if (contraction && !isAlpha(at(i + contraction[0].length))) end = i + contraction[0].length;
    else if (first !== "\r" && first !== "\n" && !isAlpha(first) && !isNumber(first) && isAlpha(at(next))) end = run(next, isAlpha);
    else if (isAlpha(first)) end = run(next, isAlpha);
    else if (isNumber(first)) {
      end = next;
      for (let digits = 1; digits < 3 && isNumber(at(end)); digits++) end += at(end).length;
    } else if (isWhitespace(first)) {
      end = run(next, isWhitespace);
      if (end > next && text[end - 1] === " " && end < text.length) end -= 1;
    } else end = run(next, (c) => !isWhitespace(c) && !isAlpha(c) && !isNumber(c));
    pieces.push(text.slice(i, end));
    i = end;
  }
  return pieces;
}

/** Splits text the way BERT does: into words, and single punctuation marks,
 * symbols and ideographs. */
function punctuatedWords(text) {
  const out = [];
  let word = "";
  const flush = () => {
    if (word) out.push(word);
    word = "";
  };
  for (const c of text) {
    if (isWhitespace(c)) flush();
    else if (/[!-\/:-@\[-`{-~]/.test(c) || !isAlphanumeric(c) || isCjk(c)) {
      flush();
      out.push(c);
    } else word += c;
  }
  flush();
  return out;
}

/** Splits text into words the way SentencePiece does: each word follows a `▁`,
 * except possibly the first. */
function metaspaceWords(text, prefixSpace) {
  return splitWhitespace(text).map((word, at) => (at === 0 && !prefixSpace && !isWhitespace(text[0]) ? word : `\u2581${word}`));
}

/** GPT-2's character for each byte, as ByteLevel models write them. */
const BYTE_CHARS = (() => {
  let shifted = 0;
  return Array.from({ length: 256 }, (_, b) =>
    String.fromCharCode((b >= 33 && b <= 126) || (b >= 161 && b <= 172) || b >= 174 ? b : 256 + shifted++),
  );
})();

/** Returns `text`'s bytes as GPT-2 characters, one character per byte. */
const gpt2Bytes = (text) => Array.from(encodeUtf8(text), (b) => BYTE_CHARS[b]).join("");
/** Returns the pieces `bytePieces` splits `text` into, each as GPT-2
 * characters. */
const byteLevel = (text) => bytePieces(text).map(gpt2Bytes);

/** The model of a tokenizer.json: returns how many tokens a word is. */
function bpeModel(model, vocab) {
  if (!Array.isArray(model.merges)) throw new Error("BPE tokenizer.json is missing `model.merges`");
  const merges = new Map();
  model.merges.forEach((entry, rank) => {
    const pair = typeof entry === "string" ? (entry.includes(" ") ? [entry.slice(0, entry.indexOf(" ")), entry.slice(entry.indexOf(" ") + 1)] : null) : entry;
    if (Array.isArray(pair) && pair.length === 2 && pair.every((part) => typeof part === "string")) merges.set(`${pair[0]}\0${pair[1]}`, rank);
  });
  const prefix = typeof model.continuing_subword_prefix === "string" ? model.continuing_subword_prefix : "";
  const suffix = typeof model.end_of_word_suffix === "string" ? model.end_of_word_suffix : "";
  const word = (text) => {
    if (!text) return 0;
    if (!suffix && vocab.has(text)) return 1;
    const chars = [...text];
    if (chars.length > 160) {
      let total = 0;
      for (let i = 0; i < chars.length; i += 96) total += word(chars.slice(i, i + 96).join(""));
      return total;
    }
    const symbols = chars.map((c, i) => (i > 0 ? prefix : "") + c + (i + 1 === chars.length ? suffix : ""));
    while (symbols.length > 1) {
      let best = -1;
      let bestRank = Infinity;
      for (let i = 0; i + 1 < symbols.length; i++) {
        const rank = merges.get(`${symbols[i]}\0${symbols[i + 1]}`);
        if (rank !== undefined && rank < bestRank) [best, bestRank] = [i, rank];
      }
      if (best < 0) break;
      const right = symbols.splice(best + 1, 1)[0];
      symbols[best] += prefix && right.startsWith(prefix) ? right.slice(prefix.length) : right;
    }
    return symbols.length;
  };
  return word;
}

function wordPieceModel(model, vocab) {
  const prefix = typeof model.continuing_subword_prefix === "string" ? model.continuing_subword_prefix : "##";
  const longest = Number.isInteger(model.max_input_chars_per_word) && model.max_input_chars_per_word >= 0 ? model.max_input_chars_per_word : 100;
  return (word) => {
    if (!word) return 0;
    if ([...word].length > longest || vocab.has(word)) return 1;
    let pieces = 0;
    for (let start = 0; start < word.length; ) {
      let end = word.length;
      while (start < end && !vocab.has((start === 0 ? "" : prefix) + word.slice(start, end))) {
        end -= end - 2 >= start && word.codePointAt(end - 2) > 0xffff ? 2 : 1;
      }
      if (start === end) return 1; // the whole word is [UNK]
      pieces += 1;
      start = end;
    }
    return pieces;
  };
}

/** Finds the lowest-penalty path through the vocabulary's pieces with the
 * Viterbi algorithm. An unknown character is a piece of its own. */
function unigramModel(model) {
  const scores = new Map();
  let longest = 1;
  for (const entry of Array.isArray(model.vocab) ? model.vocab : []) {
    if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "number") {
      longest = Math.max(longest, encodeUtf8(entry[0]).length);
      scores.set(entry[0], entry[1]);
    }
  }
  if (!Array.isArray(model.vocab)) throw new Error("Unigram tokenizer.json `model.vocab` must be an array");
  if (!scores.size) throw new Error("Unigram tokenizer.json `model.vocab` is empty");
  return (text) => {
    if (!text) return 0;
    const at = boundaries(text);
    const bytes = [0];
    for (let i = 1; i < at.length; i++) bytes.push(bytes[i - 1] + encodeUtf8(text.slice(at[i - 1], at[i])).length);
    const n = at.length - 1;
    const score = Array(n + 1).fill(-Infinity);
    const count = Array(n + 1).fill(-1);
    [score[0], count[0]] = [0, 0];
    for (let i = 0; i < n; i++) {
      if (count[i] < 0) continue;
      for (let j = i + 1; j <= n; j++) {
        if (bytes[j] - bytes[i] > longest && j > i + 1) break;
        const piece = scores.get(text.slice(at[i], at[j]));
        const candidate = score[i] + (piece !== undefined ? piece : j === i + 1 ? -20 : NaN);
        if (candidate > score[j]) [score[j], count[j]] = [candidate, count[i] + 1];
      }
    }
    return count[n] < 0 ? n : count[n];
  };
}

/** Returns whether `node`, or any object inside it, has `field` equal to
 * `value`. */
function holds(node, field, value) {
  if (node === null || typeof node !== "object") return false;
  if (!Array.isArray(node) && node[field] === value) return true;
  return Object.values(node).some((child) => holds(child, field, value));
}

/** Creates the tokenizer for a HuggingFace tokenizer.json. */
function huggingFace(name, bytes) {
  let root;
  try {
    root = JSON.parse(decodeUtf8Lossy(bytes));
  } catch (error) {
    throw new Error(`Invalid HuggingFace tokenizer.json: ${error.message}`);
  }
  if (root === null || typeof root !== "object" || root.model === undefined) throw new Error("tokenizer.json is missing a `model` object");
  const model = root.model !== null && typeof root.model === "object" ? root.model : {};
  const { normalizer, pre_tokenizer: pre } = root;
  const lowercase = holds(normalizer, "lowercase", true);
  const type =
    typeof model.type === "string"
      ? model.type
      : model.merges !== undefined
        ? "BPE"
        : Array.isArray(model.vocab)
          ? "Unigram"
          : "WordPiece";
  const split = holds(pre, "type", "ByteLevel")
    ? "byte_level"
    : holds(pre, "type", "Metaspace") || holds(normalizer, "type", "Replace") || type === "Unigram"
      ? "metaspace"
      : "words";
  const prefixSpace = !(pre && (pre.add_prefix_space === false || pre.prepend_scheme === "never"));
  const added = (Array.isArray(root.added_tokens) ? root.added_tokens : [])
    .filter((token) => token && token.special !== true && typeof token.content === "string" && token.content)
    .map((token) => token.content)
    .sort((a, b) => encodeUtf8(b).length - encodeUtf8(a).length);

  let vocab;
  if (type === "BPE" || type === "WordPiece") {
    if (model.vocab === null || typeof model.vocab !== "object" || Array.isArray(model.vocab)) {
      throw new Error("tokenizer.json `model.vocab` is missing or not an object");
    }
    vocab = new Set(Object.keys(model.vocab).filter((token) => Number.isInteger(model.vocab[token]) && model.vocab[token] >= 0));
    if (!vocab.size) throw new Error("tokenizer.json `model.vocab` is empty");
  }
  let segment;
  if (type === "BPE") {
    const word = bpeModel(model, vocab);
    const words = {
      byte_level: byteLevel,
      metaspace: (text) => metaspaceWords(text, prefixSpace),
      words: punctuatedWords,
    }[split];
    segment = (text) => words(text).reduce((total, piece) => total + word(piece), 0);
  } else if (type === "WordPiece") {
    const word = wordPieceModel(model, vocab);
    segment = (text) => punctuatedWords(text).reduce((total, piece) => total + word(piece), 0);
  } else if (type === "Unigram") {
    const viterbi = unigramModel(model);
    segment = (text) => {
      if (split !== "metaspace") return viterbi(text);
      const spaced = trim(text).replace(/ /g, "\u2581");
      return !spaced ? 0 : viterbi(prefixSpace && !spaced.startsWith("\u2581") ? `\u2581${spaced}` : spaced);
    };
  } else {
    throw new Error(`Unsupported HuggingFace tokenizer model type \`${type}\``);
  }
  const countSegment = (text) => (text ? segment(lowercase ? text.toLowerCase() : text) : 0);

  // An added token counts as one token wherever it occurs
  const known = new Map();
  function count(text) {
    if (!added.length) return countSegment(text);
    if (known.has(text)) return known.get(text);
    let total = 0;
    for (let at = 0; at < text.length; ) {
      const token = added.find((token) => text.startsWith(token, at));
      if (token) {
        total += 1;
        at += token.length;
        continue;
      }
      const next = Math.min(text.length, ...added.map((token) => text.indexOf(token, at)).filter((found) => found >= 0));
      total += countSegment(text.slice(at, next));
      at = next;
    }
    known.set(text, total);
    return total;
  }

  return counting(name, count);
}

/** Returns the end of the longest prefix of `text` that is within `max` tokens
 * according to `count`, or `least` when not even its first character fits. */
function searchPrefix(text, max, count, least) {
  const at = boundaries(text);
  let [low, high, best] = [1, at.length - 1, least];
  while (low <= high) {
    const mid = low + ((high - low) >> 1);
    if (count(text.slice(0, at[mid])) <= max) [best, low] = [at[mid], mid + 1];
    else if (mid === 1) break;
    else high = mid - 1;
  }
  return best;
}

/** Creates the tokenizer named `name`. It counts a text's tokens with `count`,
 * and finds where the longest prefix or suffix within a token limit ends or
 * starts. For the prefix it uses `prefixWithin` when the caller supplies a
 * better method. */
function counting(name, count, prefixWithin) {
  /** Returns the end of the longest prefix of `text` within `max` tokens, and
   * at least its first character. */
  const prefix = (text, max) => {
    if (!text || max === 0) return 0;
    return count(text) <= max ? text.length : searchPrefix(text, max, count, boundaries(text)[1]);
  };

  /** Returns the start of the longest suffix of `text` within `max` tokens. */
  function suffixWithin(text, max) {
    if (!text || max === 0) return text.length;
    if (count(text) <= max) return 0;
    const at = boundaries(text);
    let [low, high, best] = [0, at.length - 1, text.length];
    while (low <= high) {
      const mid = low + ((high - low) >> 1);
      if (count(text.slice(at[mid])) <= max) {
        best = at[mid];
        if (mid === 0) break;
        high = mid - 1;
      } else low = mid + 1;
    }
    return best;
  }
  return { name, count, prefixWithin: prefixWithin ?? prefix, suffixWithin };
}

/** ReadKnit's estimate of a text's token count without a vocabulary: one token
 * per word plus one for every five letters after its first, one token for every
 * three digits, one per ideograph, one for every four repetitions of a symbol,
 * and one per paragraph break. */
function heuristic() {
  const count = (text) => {
    const chars = [...text];
    let tokens = 0;
    for (let i = 0; i < chars.length; ) {
      const c = chars[i++];
      /** Returns the length of the run of characters, starting at `c`, that
       * pass `test`. */
      const run = (test) => {
        const from = i - 1;
        while (i < chars.length && test(chars[i])) i++;
        return i - from;
      };
      if (isWhitespace(c)) {
        let newlines = c === "\n" ? 1 : 0;
        for (; i < chars.length && isWhitespace(chars[i]); i++) newlines += chars[i] === "\n" ? 1 : 0;
        if (newlines >= 2) tokens += 1;
      } else if (isCjk(c)) tokens += 1;
      else if (isAlpha(c)) tokens += 1 + Math.floor((run((next) => isAlpha(next) && !isCjk(next)) - 1) / 5);
      else if (isNumber(c)) tokens += Math.ceil(run(isNumber) / 3);
      else tokens += Math.ceil(run((next) => next === c) / 4);
    }
    return tokens;
  };
  return counting("heuristic", count);
}

/** Returns the number of tokens in `piece` (its bytes, one character each)
 * after byte pairs are merged, lowest-ranked pair first. */
function bpePieceCount(piece, ranks) {
  if (!piece) return 0;
  if (piece.length === 1 || ranks.has(piece)) return 1;
  // A very long run of bytes without a break (such as minified base64) is
  // counted in parts
  if (piece.length > 192) {
    let total = 0;
    for (let i = 0; i < piece.length; i += 128) total += bpePieceCount(piece.slice(i, i + 128), ranks);
    return total;
  }
  const parts = [...piece];
  while (parts.length > 1) {
    let [best, bestRank] = [-1, 0xffffffff];
    for (let i = 0; i + 1 < parts.length; i++) {
      const rank = ranks.get(parts[i] + parts[i + 1]);
      if (rank !== undefined && rank < bestRank) [best, bestRank] = [i, rank];
    }
    if (best < 0) break;
    parts.splice(best, 2, parts[best] + parts[best + 1]);
  }
  return parts.length;
}

/** Creates the tokenizer for a .tiktoken file (cl100k_base, o200k_base, ...).
 * Each line is one token: its bytes in base64, then its rank. */
function tiktoken(name, bytes) {
  const content = decodeUtf8Lossy(bytes);
  if (content.includes("\ufffd")) throw new Error("Invalid UTF-8 in .tiktoken data");
  const ranks = new Map();
  lines(content.replace(/^\ufeff+/, "")).forEach((line, at) => {
    line = trim(line);
    if (!line) return;
    const space = line.search(/\p{White_Space}/u);
    if (space < 0) throw new Error(`Malformed .tiktoken entry on line ${at + 1}`);
    const token = decodeBase64(trim(line.slice(0, space)));
    if (!token || !token.length) throw new Error(`Invalid base64 token on .tiktoken line ${at + 1}`);
    const rank = trim(line.slice(space + 1));
    if (!/^\+?[0-9]+$/.test(rank) || Number(rank) > 0xffffffff) throw new Error(`Invalid rank number on .tiktoken line ${at + 1}`);
    ranks.set(Array.from(token, (b) => BYTE_CHARS[b]).join(""), Number(rank));
  });
  if (!ranks.size) throw new Error("The .tiktoken file contains no vocabulary entries");
  const count = (text) => byteLevel(text).reduce((total, piece) => total + bpePieceCount(piece, ranks), 0);
  /** Returns the end of the pieces of `text` that fit in `max`, plus as much of
   * the next piece as fits. */
  const prefixWithin = (text, max) => {
    if (!text || max === 0) return 0;
    let [used, start] = [0, 0];
    for (const piece of bytePieces(text)) {
      const tokens = bpePieceCount(gpt2Bytes(piece), ranks);
      if (used + tokens > max) {
        const end = start + (used < max ? searchPrefix(piece, max - used, count, 0) : 0);
        return end > 0 ? end : boundaries(text)[1];
      }
      used += tokens;
      start += piece.length;
    }
    return text.length;
  };
  return counting(name, count, prefixWithin);
}

/** Loads the tokenizer `given`, `{ name, format, bytes }`: a .tiktoken file or
 * a tokenizer.json according to its `format`, or otherwise according to its
 * first byte that is not white space (`{`). */
function loadTokenizer(given) {
  const name = typeof given.name === "string" && given.name ? given.name : "custom";
  const first = given.bytes.find((b) => ![0x20, 0x09, 0x0a, 0x0c, 0x0d].includes(b));
  const format = given.format ?? (first === 0x7b ? "hugging_face_json" : "tiktoken");
  if (format === "tiktoken") return tiktoken(name, given.bytes);
  if (format === "hugging_face_json") return huggingFace(name, given.bytes);
  throw new Error(`unknown variant \`${format}\`, expected \`tiktoken\` or \`hugging_face_json\``);
}

// ---------------------------------------------------------------------------
// The document's Markdown, as ReadKnit's Markdown renderer writes it, with
// links as the page wrote them and no added anchors

const MARKDOWN = new Markdown({ href: (href) => href, linkedAnchors: new Set() });
const markdown = (blocks) => MARKDOWN.blocks(blocks);

// ---------------------------------------------------------------------------
// Chunking: blocks are split into units that fit the budget, and units are
// packed into passages

/** Adds `images` to `out`, each once. */
function addImages(out, images) {
  for (const image of images) {
    if (!out.some((had) => had.src === image.src && had.alt === image.alt)) out.push(image);
  }
  return out;
}

/** Returns the images among `inlines`, each once. */
const imagesOf = (inlines) =>
  addImages([], inlines.filter((inline) => inline.type === "image").map((inline) => ({ src: imageSrcAsIs(inline.source), alt: inline.alt })));

function inlinesOf(blocks) {
  const out = [];
  visitInlines(blocks, (inline) => out.push(inline));
  return out;
}

const inlinesIn = (content) => inlinesOf([{ type: "paragraph", content }]);

/** Returns the first name in `block` that a link can point to, or null when
 * there is none. */
function firstAnchor(block) {
  const before = block.id || (block.anchors || []).find(Boolean);
  if (before) return before;
  const inline = inlinesOf([block]).find((inline) => inline.type === "anchor" && inline.id);
  return inline ? inline.id : null;
}

const firstOf = (anchors) => anchors.find((anchor) => anchor !== null) ?? null;

/** Creates a unit: a piece of content, as Markdown and as text, to pack into
 * passages. */
const unit = (markdown, text, path, anchor, images = []) => ({ markdown, text, path, anchor, images });
const isEmpty = (unit) => !trim(unit.markdown) && !trim(unit.text);
const joined = (a, b) => (a && b ? `${a}\n\n${b}` : a || b);

function merged(first, second) {
  const images = addImages([...first.images], second.images);
  return unit(joined(first.markdown, second.markdown), joined(first.text, second.text), second.path, first.anchor ?? second.anchor, images);
}

/** Splits prose into sentences, each with the white space that follows it. */
function sentences(text) {
  const out = [];
  const end = /[.!?;]\p{White_Space}+/gu;
  let start = 0;
  for (let found; (found = end.exec(text)); start = end.lastIndex) out.push(text.slice(start, end.lastIndex));
  if (start < text.length) out.push(text.slice(start));
  return out;
}

function chunker(tokens, config, document, out) {
  const { count } = tokens;
  const { max_tokens: maxTokens, overlap_tokens: overlapTokens, prepend_heading_path, include_image_alt: alt } = config;
  const textOf = (content) => inlinesText(content, alt);
  const blocksUnit = (blocks, path, anchor) => unit(markdown(blocks), plainText(blocks, alt), path, anchor, imagesOf(inlinesOf(blocks)));
  const unitTokens = (unit) => Math.max(count(unit.markdown), count(unit.text));
  const payloadTokens = ([markdown, text]) => Math.max(count(markdown), count(text));

  /** Returns the breadcrumb line of `path` that a passage starts with. When the
   * whole path costs more than a third of the budget, it uses the deepest part
   * of the path instead. */
  function header(path) {
    if (!prepend_heading_path) return null;
    for (let start = 0; start < path.length; start++) {
      const candidate = `${path.slice(start).join(" > ")}\n\n`;
      if (count(candidate) <= Math.floor(maxTokens / 3)) return candidate;
    }
    return null;
  }

  const budgetUnder = (path) => {
    const line = header(path);
    return Math.max(maxTokens - (line === null ? 0 : count(line) + 1), 1);
  };

  function assembled(prefix, units) {
    const body = (key) => units.map((unit) => unit[key]).filter(Boolean).join("\n\n");
    const [markdown, text] = [body("markdown"), body("text")];
    if (!prefix) return [markdown, text];
    return [markdown ? prefix + markdown : trimEnd(prefix), text ? prefix + text : trimEnd(prefix)];
  }

  /** Splits `text` into pieces within `budget`, between words where possible.
   */
  function splitPlain(text, budget) {
    const out = [];
    for (let rest = trim(text); rest; ) {
      if (count(rest) <= budget) {
        out.push(rest);
        break;
      }
      const most = tokens.prefixWithin(rest, budget);
      let cut = most;
      if (!isWhitespace(rest[most])) {
        let space = most - 1;
        while (space >= 0 && !isWhitespace(rest[space])) space -= 1;
        if (space > 0 && trim(rest.slice(0, space))) cut = space;
      }
      if (trim(rest.slice(0, cut))) out.push(trim(rest.slice(0, cut)));
      rest = trimStart(rest.slice(cut));
    }
    return out;
  }

  /** Returns `unit`, or its pieces, each within `budget`. This is the last
   * resort. */
  function enforced(whole, budget) {
    budget = Math.max(budget, 1);
    if (unitTokens(whole) <= budget) return [whole];
    const markdowns = splitPlain(whole.markdown, budget);
    const texts = splitPlain(whole.text, budget);
    const out = [];
    for (let i = 0; i < Math.max(markdowns.length, texts.length); i++) {
      const markdown = markdowns[i] ?? "";
      const text = texts[i] ?? markdown;
      if (trim(markdown) || trim(text)) out.push(unit(markdown, text, whole.path, whole.anchor, i === 0 ? whole.images : []));
    }
    return out;
  }

  /** Splits `block` along its structure into units within `budget`. */
  function decomposed(block, path, anchor, budget) {
    budget = Math.max(budget, 1);
    const whole = blocksUnit([block], path, anchor);
    if (isEmpty(whole)) return [];
    if (unitTokens(whole) <= budget) return [whole];
    switch (block.type) {
      case "table":
        return tableUnits(block.caption, block.rows, path, anchor, budget);
      case "code":
        return codeUnits(block.language, block.text, path, anchor, budget);
      case "list":
        return listUnits(block, path, anchor, budget);
      case "definitions":
        return definitionUnits(block.entries, path, anchor, budget);
      case "quote": {
        const out = [];
        for (const inner of block.blocks) {
          for (const sub of decomposed(inner, path, firstAnchor(inner) ?? anchor, Math.max(Math.floor((budget * 4) / 5), 1))) {
            sub.markdown = quoted(sub.markdown);
            out.push(...enforced(sub, budget));
          }
        }
        return out;
      }
      case "paragraph":
      case "heading":
        return inlineUnits(block.content, path, anchor, budget);
      default:
        return [];
    }
  }

  function tableUnits(caption, rows, path, anchor, budget) {
    if (!rows.length) return inlineUnits(caption, path, anchor, budget);
    const table = (rows) => blocksUnit([{ type: "table", caption, rows }], path, anchor);
    if (rows.length === 1 || unitTokens(table([rows[0]])) >= budget) return linearized(caption, rows, path, anchor, budget);
    const out = [];
    for (let i = 1; i < rows.length; ) {
      let j = i;
      while (j < rows.length && unitTokens(table([rows[0], ...rows.slice(i, j + 1)])) <= budget) j += 1;
      if (j > i) {
        out.push(table([rows[0], ...rows.slice(i, j)]));
        i = j;
      } else {
        // The header and this row together exceed the budget, so the row is
        // written as text, with each value after its column's name
        out.push(...linearized(caption, [rows[0], rows[i]], path, anchor, budget));
        i += 1;
      }
    }
    return out;
  }

  function linearized(caption, rows, path, anchor, budget) {
    const headers = rows[0].map((cell) => trim(textOf(cell.content)));
    const body = rows.length > 1 ? rows.slice(1) : rows;
    const out = trim(textOf(caption)) ? [textOf(caption)] : [];
    for (const row of body) {
      const pairs = row
        .map((cell, at) => (headers[at] && rows.length > 1 ? `${headers[at]}: ` : "") + textOf(cell.content))
        .filter((pair) => trim(pair));
      if (pairs.length) out.push(pairs.join(" | "));
    }
    const images = [];
    body.forEach((row) => row.forEach((cell) => addImages(images, imagesOf(inlinesIn(cell.content)))));
    return enforced(unit(out.join("\n"), out.join("\n"), path, anchor, images), budget);
  }

  function codeUnits(language, code, path, anchor, budget) {
    const clean = trimNewlines(code);
    if (!clean) return [];
    const fence = fenceOf(clean);
    const wrap = (slice) => unit(`${fence}${language}\n${slice}\n${fence}`, slice, path, anchor);
    const fenceCost = count(`${fence}${language}\n\n${fence}`);
    if (fenceCost >= budget) return splitPlain(clean, budget).map((slice) => unit(slice, slice, path, anchor));
    const atoms = clean.split("\n").flatMap((line) => (unitTokens(wrap(line)) <= budget ? [line] : splitPlain(line, Math.max(budget - fenceCost - 1, 1))));
    // Lines are packed into fenced blocks, split at a blank line where there is
    // one
    const out = [];
    for (let i = 0; i < atoms.length; ) {
      let j = i + 1;
      let blank = null;
      for (; j <= atoms.length && unitTokens(wrap(atoms.slice(i, j).join("\n"))) <= budget; j++) {
        if (!trim(atoms[j - 1]) && j - 1 > i) blank = j - 1;
      }
      const accepted = Math.max(j - 1, i + 1);
      const end = accepted < atoms.length && blank !== null ? blank : accepted;
      const slice = trimNewlines(atoms.slice(i, end).join("\n"));
      if (slice) out.push(...enforced(wrap(slice), budget));
      for (i = end; i < atoms.length && !trim(atoms[i]); i++);
    }
    return out;
  }

  function listUnits({ ordered, start, items }, path, anchor, budget) {
    const list = (from, to) => blocksUnit([{ type: "list", ordered, start: start + from, items: items.slice(from, to) }], path, anchor);
    const out = [];
    for (let i = 0; i < items.length; ) {
      let fits = 0;
      for (let j = i + 1; j <= items.length && unitTokens(list(i, j)) <= budget; j++) fits = j;
      if (fits > i) {
        out.push(list(i, fits));
        i = fits;
        continue;
      }
      // An item over the budget is split into its blocks, with the first one
      // after the item's marker
      const itemAnchor = firstOf(items[i].map(firstAnchor)) ?? anchor;
      const marker = ordered ? `${start + i}. ` : "- ";
      const inner = Math.max(budget - count(marker) - 1, 1);
      const units = items[i].flatMap((block) => decomposed(block, path, itemAnchor, inner));
      if (units.length && !units[0].markdown.startsWith("```") && !units[0].markdown.startsWith("|")) {
        units[0].markdown = marker + units[0].markdown;
      }
      units.forEach((sub) => out.push(...enforced(sub, budget)));
      i += 1;
    }
    return out;
  }

  function definitionUnits(entries, path, anchor, budget) {
    // Terms, each run grouped with the descriptions that follow it
    const groups = [];
    for (const entry of entries) {
      const last = groups[groups.length - 1];
      if (last && (entry.type === "description" || last.every((had) => had.type === "term"))) last.push(entry);
      else groups.push([entry]);
    }
    const list = (entries) => blocksUnit([{ type: "definitions", entries }], path, anchor);
    const out = [];
    for (let i = 0; i < groups.length; ) {
      let fits = 0;
      for (let j = i + 1; j <= groups.length && unitTokens(list(groups.slice(i, j).flat())) <= budget; j++) fits = j;
      if (fits > i) {
        out.push(list(groups.slice(i, fits).flat()));
        i = fits;
        continue;
      }
      let term = null;
      for (const entry of groups[i]) {
        if (entry.type === "term") {
          term = term ? merged(term, list([entry])) : list([entry]);
          continue;
        }
        for (const sub of entry.blocks.flatMap((block) => decomposed(block, path, anchor, budget))) {
          const together = term && merged(term, sub);
          if (together && unitTokens(together) <= budget) out.push(together);
          else out.push(...(term ? enforced(term, budget) : []), ...enforced(sub, budget));
          term = null;
        }
      }
      if (term) out.push(...enforced(term, budget));
      i += 1;
    }
    return out;
  }

  /** Splits inline content that is over the budget into units of sentences and
   * whole spans. A formula, code span, link or image stays whole where it fits.
   */
  function inlineUnits(content, path, anchor, budget) {
    const atoms = [];
    for (const inline of content) {
      if (inline.type === "text") {
        sentences(inline.text).forEach((sentence) => atoms.push({ markdown: escapeText(sentence), text: sentence, anchor: null, images: [] }));
      } else if (inline.type === "line_break") atoms.push({ markdown: "\n", text: "\n", anchor: null, images: [] });
      else if (inline.type === "anchor") atoms.push({ markdown: "", text: "", anchor: inline.id, images: [] });
      else {
        const found = inlinesIn([inline]).find((inner) => inner.type === "anchor");
        const markdownOf = markdown([{ type: "paragraph", content: [inline] }]);
        atoms.push({ markdown: markdownOf, text: textOf([inline]), anchor: found ? found.id : null, images: imagesOf(inlinesIn([inline])) });
      }
    }
    const out = [];
    let current = unit("", "", path, anchor);
    const flush = () => {
      const [markdown, text] = [trim(current.markdown), trim(current.text)];
      if (markdown || text) out.push(unit(markdown, text, path, current.anchor, current.images));
      current = unit("", "", path, current.anchor);
    };
    const fits = (markdown, text) => Math.max(count(trim(markdown)), count(trim(text))) <= budget;
    for (const atom of atoms) {
      if (atom.anchor !== null) current.anchor = atom.anchor;
      if (!atom.markdown && !atom.text) continue;
      if (fits(current.markdown + atom.markdown, current.text + atom.text)) {
        current.markdown += atom.markdown;
        current.text += atom.text;
        addImages(current.images, atom.images);
        continue;
      }
      flush();
      if (fits(atom.markdown, atom.text)) Object.assign(current, { markdown: atom.markdown, text: atom.text, images: atom.images });
      else out.push(...enforced(unit(trim(atom.markdown), trim(atom.text), path, current.anchor, atom.images), budget));
    }
    flush();
    return out;
  }

  /** Returns the end of `unit` that the next passage repeats: its last words
   * within the overlap. Returns null when the unit contains a fence or a table,
   * because the end of one alone would not read correctly. */
  function overlapTail(unit) {
    if (lines(unit.markdown).some((line) => /^[>\p{White_Space}]*(```|\|)/u.test(line))) return null;
    const tail = (text) => {
      const start = tokens.suffixWithin(text, overlapTokens);
      if (start === 0 || start >= text.length || isWhitespace(text[start - 1])) return trim(text.slice(start));
      const space = text.slice(start).search(/\p{White_Space}/u);
      return trim(space >= 0 ? text.slice(start + space) : text.slice(start));
    };
    const [markdown, text] = [tail(unit.markdown), tail(unit.text)];
    return markdown && text ? { markdown, text, path: unit.path, anchor: unit.anchor, images: [] } : null;
  }

  function chunkSection(section, order, sectionPath, key) {
    const stack = [];
    let active = null;
    let pending = [];
    const units = [];
    const pathNow = () => stack.reduce((path, [, title]) => (endsIn(path, title) ? path : [...path, title]), sectionPath);
    for (const block of section.blocks) {
      active = firstAnchor(block) ?? active;
      if (block.type === "heading") {
        const title = trim(textOf(block.content));
        while (stack.length && stack[stack.length - 1][0] >= block.level) stack.pop();
        if (title && !endsIn(sectionPath, title)) stack.push([block.level, title]);
        pending.push({ block, path: pathNow(), anchor: active });
        continue;
      }
      if (block.type === "rule") continue;
      const path = pathNow();
      const budget = budgetUnder(path);
      if (!pending.length) {
        units.push(...decomposed(block, path, active, budget));
        continue;
      }
      // A heading stays with what follows it: the whole block, or its first
      // part
      const headings = pending.map((heading) => heading.block);
      const headingAnchor = firstOf(pending.map((heading) => heading.anchor)) ?? active;
      pending = [];
      const whole = blocksUnit([...headings, block], path, headingAnchor);
      if (!isEmpty(whole) && unitTokens(whole) <= budget) {
        units.push(whole);
        continue;
      }
      const heading = blocksUnit(headings, path, headingAnchor);
      let subs = decomposed(block, path, active, budget);
      if (subs.length && unitTokens(merged(heading, subs[0])) <= budget) subs[0] = merged(heading, subs[0]);
      else if (subs.length) {
        // Split again, leaving room for the heading
        const [first, ...rest] = decomposed(block, path, active, Math.max(budget - unitTokens(heading) - 1, 1));
        const together = first && merged(heading, first);
        if (together && unitTokens(together) <= budget) subs = [together, ...rest];
        else subs = [...enforced(heading, budget), ...(first ? [first] : []), ...rest];
      } else if (!isEmpty(heading)) subs = enforced(heading, budget);
      units.push(...subs);
    }
    // A heading at the end of the section
    if (pending.length) {
      const path = pending[pending.length - 1].path;
      const trailing = blocksUnit(
        pending.map((heading) => heading.block),
        path,
        firstOf(pending.map((heading) => heading.anchor)) ?? active,
      );
      if (!isEmpty(trailing)) units.push(...enforced(trailing, budgetUnder(path)));
    }
    if (units.length) pack(section, order, key, units);
  }

  /** Packs the units of a section into passages. Each passage starts with a
   * breadcrumb line and the end of the previous passage, and is filled up to
   * the budget. */
  function pack(section, order, key, units) {
    const { attribution } = section;
    for (let cursor = 0, index = 0; cursor < units.length; index++) {
      const path = units[cursor].path;
      const prefix = header(path);
      const overlap = [];
      if (cursor > 0 && overlapTokens > 0) {
        const prefixTokens = prefix ? count(prefix) : 0;
        for (let back = cursor; back > 0; back--) {
          const probe = [units[back - 1], ...overlap];
          const cost = Math.max(payloadTokens(assembled(prefix, probe)) - prefixTokens, 0);
          if (cost > overlapTokens || payloadTokens(assembled(prefix, [...probe, units[cursor]])) > maxTokens) break;
          overlap.unshift(units[back - 1]);
        }
        const tail = overlap.length ? null : overlapTail(units[cursor - 1]);
        if (tail && payloadTokens(assembled(prefix, [tail, units[cursor]])) <= maxTokens) overlap.push(tail);
      }
      const own = [units[cursor]];
      for (cursor += 1; cursor < units.length && payloadTokens(assembled(prefix, [...overlap, ...own, units[cursor]])) <= maxTokens; cursor++) {
        own.push(units[cursor]);
      }
      let [markdown, text] = assembled(prefix, [...overlap, ...own]);
      // Joining may have pushed a passage one token over the budget
      if (count(markdown) > maxTokens) markdown = trimEnd(markdown.slice(0, tokens.prefixWithin(markdown, maxTokens)));
      if (count(text) > maxTokens) text = trimEnd(text.slice(0, tokens.prefixWithin(text, maxTokens)));
      const anchor = firstOf(own.map((unit) => unit.anchor)) ?? firstOf(overlap.map((unit) => unit.anchor));
      const images = [...overlap, ...own].reduce((images, unit) => addImages(images, unit.images), []);
      const source = attribution.source;
      out.push({
        chunk_id: `${key}-s${String(order).padStart(3, "0")}-c${String(index).padStart(3, "0")}`,
        chunk_index: out.length,
        section_chunk_index: index,
        display_order: order,
        book_title: document.details.title,
        book_author: document.details.author,
        section_title: section.title,
        by_line: attribution.author || document.details.author,
        published: attribution.published,
        lang: attribution.language || document.details.lang_code,
        source_url: source,
        citation_url: source && anchor ? `${source.split("#")[0]}#${anchor}` : source,
        anchor: anchor ?? undefined,
        heading_path: path,
        content_hash: fnv1a(markdown),
        tokenizer: tokens.name,
        token_count: count(markdown),
        text_token_count: count(text),
        markdown,
        text,
        images: images.length ? images : undefined,
      });
    }
  }

  return chunkSection;
}

/** Returns the document's key used in chunk ids: its identifier converted to an
 * anchor, or otherwise a key derived from its title. */
const documentKey = (document) => anchorId(document.identifier) || fnv1a(document.details.title).slice(0, 12);

function render(document, capabilities, output) {
  const records = [];
  const config = chunkConfig();
  const tokens = config.tokenizer === null ? heuristic() : loadTokenizer(config.tokenizer);
  const section = chunker(tokens, config, document, records);
  const key = documentKey(document);
  let order = 1;
  const walk = (sections, ancestors) => {
    for (const each of sections) {
      const title = trim(each.title);
      const path = title && !endsIn(ancestors, title) ? [...ancestors, title] : ancestors;
      const at = order++;
      if (each.blocks.length) section(each, at, path, key);
      walk(each.sections, path);
    }
  };
  const title = trim(document.details.title);
  walk(document.sections, title ? [title] : []);
  output.write(`${safeExportStem(document.details.title)}.chunks.jsonl`, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
}

/** The manifest for ReadKnit for Chrome: how it lists this format and the
 * options it asks the user for (see README.md). `chunkConfig` reads these
 * options. */
const chrome = {
  group: "embedding",
  action: "Export Chunks",
  options: [
    {
      fields: [
        { name: "tokenizer", desc: "Target model / tokenizer", required: true, type: { tokenizer: { default: "heuristic" } } },
        { name: "max_tokens", desc: "Max tokens", required: true, type: { number: { min: 1, default: 512 } } },
        { name: "overlap_tokens", desc: "Overlap tokens", required: true, type: { number: { min: 0, default: 64 } } },
        { name: "prepend_heading_path", desc: "Prepend Book > Section > Heading breadcrumb to each chunk", required: false, type: { bool: { default: true } } },
        { name: "include_image_alt", desc: "Include image alt descriptions in plain text", required: false, type: { bool: { default: true } } },
      ],
    },
  ],
};

module.exports = { metadata, render, chrome };
