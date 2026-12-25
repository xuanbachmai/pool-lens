/*
 * The tokens the wallet page looks for.
 *
 * A chain cannot be asked what an address owns, only whether it owns a particular token, so the
 * page needs a list. This takes the public Uniswap and PancakeSwap lists and keeps an entry only
 * if the contract itself agrees about its decimals: a wrong decimal turns dust into a fortune.
 * Working from a list also keeps out the scam tokens that get dropped into wallets.
 *
 *   node tools/token-list.mjs       writes data/tokens.json, about ten seconds
 */
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowserModules } from './browser-modules.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'tokens.json');
const LISTS = ['https://tokens.uniswap.org', 'https://tokens.pancakeswap.finance/pancakeswap-extended.json'];
const CHAIN_ID = { eth: 1, base: 8453, bsc: 56, arbitrum: 42161, optimism: 10, polygon_pos: 137 };
// The chain's own coin under a contract address. It is read as the coin, so not counted twice.
const NATIVE = new Set(['0x0000000000000000000000000000000000001010',
  '0xdeaddeaddeaddeaddeaddeaddeaddeaddead0000']);

const LP = loadBrowserModules(['util', 'positions', 'tokens'], { fetch: globalThis.fetch });

const all = (await Promise.all(LISTS.map(async (u) => {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`${u} returned HTTP ${r.status}`);
  return (await r.json()).tokens;
}))).flat();

const chains = {};
await Promise.all(Object.entries(CHAIN_ID).map(async ([chain, id]) => {
  const by = new Map();
  for (const t of all) {
    const a = String(t.address).toLowerCase();
    if (t.chainId !== id || !/^0x[0-9a-f]{40}$/.test(a) || NATIVE.has(a) || by.has(a)) continue;
    if (!/^[\x21-\x7e]{1,24}$/.test(t.symbol)) continue;
    by.set(a, [a, t.symbol, t.decimals]);
  }
  const list = [...by.values()];
  const dec = await LP.tokens.multicall(chain, list.map(([to]) => ({ to, data: '0x313ce567' })));
  const good = list.filter((t, i) => dec[i] !== null && Number(dec[i]) === t[2]);
  console.log(`${chain}: ${good.length} kept, ${list.length - good.length} dropped`,
    list.filter((t) => !good.includes(t)).slice(0, 8).map((t) => t[1]).join(', '));
  if (good.length < list.length * 0.8) throw new Error(`${chain}: too many dropped to trust this run`);
  chains[chain] = good.sort((a, b) => a[0] < b[0] ? -1 : 1);
}));

const ordered = Object.fromEntries(Object.keys(CHAIN_ID).map((c) => [c, chains[c]]));
await writeFile(OUT, JSON.stringify({ asOf: new Date().toISOString().slice(0, 10), chains: ordered })
  .replace(/\],\[/g, '],\n[') + '\n');
console.log('wrote', OUT);
