/*
 * Every protocol and chain DefiLlama tracks, small enough to search in the browser.
 *
 * Their protocol list is ten megabytes, which is no way to answer "what is Morpho". This keeps
 * the name, the category, the chains and the size, and drops the rest. Sizes are as old as the
 * file, so the page prints its date beside them.
 *
 *   node tools/market.mjs       writes data/market.json, a few seconds
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'market.json');
const get = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  return res.json();
};
const [all, allChains] = await Promise.all([get('https://api.llama.fi/protocols'), get('https://api.llama.fi/v2/chains')]);
const size = (v) => Math.max(0, Math.round(v || 0));

const chains = allChains.map((c) => [c.name, size(c.tvl), c.tokenSymbol || '']).sort((a, b) => b[1] - a[1]);
const at = new Map(chains.map((c, i) => [c[0], i]));
const categories = [...new Set(all.map((p) => p.category || 'Other'))].sort();
const slugOf = (name) => name.toLowerCase().replace(/ /g, '-');
const protocols = all.sort((a, b) => size(b.tvl) - size(a.tvl)).map((p) => {
  const row = [p.name, categories.indexOf(p.category || 'Other'), size(p.tvl), (p.chains || []).map((c) => at.get(c)).filter((i) => i !== undefined)];
  if (p.slug !== slugOf(p.name)) row.push(p.slug);
  return row;
});

const before = await readFile(OUT, 'utf8').then(JSON.parse).catch(() => null);
if (before && (protocols.length < before.protocols.length * 0.9 || chains.length < before.chains.length * 0.9)) {
  throw new Error('A tenth of the list is missing since last time, so the reading was probably short.');
}
await writeFile(OUT, JSON.stringify({ asOf: new Date().toISOString().slice(0, 10), categories, chains, protocols }).replace(/\]\],\[/g, ']],\n[') + '\n');
console.log(`${protocols.length} protocols, ${chains.length} chains, ${categories.length} categories`);
