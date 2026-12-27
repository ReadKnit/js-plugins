// Run only for one maintainer-approved exporter release. No Git or network writes.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const [id, version, notes] = process.argv.slice(2);
const index = JSON.parse(readFileSync('index.json', 'utf8'));
if (!index.plugins.includes(id) || !/^\d+\.\d+\.\d+$/.test(version) || !notes?.trim() || process.argv.length !== 5) {
  throw new Error('Usage: node prepare-release.mjs ID MAJOR.MINOR.PATCH "Release notes"');
}
const previous = index.releases[id];
for (const prior of [previous?.version, previous?.previouslyOffered].filter(Boolean)) {
  const old = prior.split('.').map(Number);
  const next = version.split('.').map(Number);
  const at = next.findIndex((part, i) => part !== old[i]);
  if (at < 0 || next[at] < old[at]) throw new Error(`Choose a version above ${prior} for ${id}`);
}
const file = id + '.js';
const draft = readFileSync(file, 'utf8');
const field = /^  version: "([\d.]+)",$/m;
if (!field.test(draft) || !draft.includes(`id: "${id}"`)) throw new Error('Check exporter metadata');
const source = draft.replace(field, `  version: "${version}",`);
const blob = createHash('sha1').update(`blob ${Buffer.byteLength(source)}\0${source}`).digest('hex');
const minimum = /"min-extension-version":\s*"([\d.]+)"/.exec(source)?.[1];
index.releases[id] = { version, blob, notes, 'min-extension-version': minimum };
writeFileSync(file, source);
writeFileSync('index.json', JSON.stringify(index, null, 2) + '\n');
console.log(`Prepared ${id} ${version}. Review the script and index before committing.`);
