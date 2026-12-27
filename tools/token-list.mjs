/*
 * The tokens the wallet page looks for.
 *
 * A chain cannot be asked what an address owns, only whether it owns a particular token, so the
 * page needs a list. This takes the public Uniswap and PancakeSwap lists and keeps an entry only
 * if the contract itself agrees about its decimals: a wrong decimal turns dust into a fortune.
 * Working from a list also keeps out the scam tokens that get dropped into wallets.
 *
 * Those two barely cover the newer chains, so CoinGecko's list is added there, keeping only what
 * has a price: a token nobody can price adds a line to the page and nothing to the total. It lists
 * copies as well. On 2026-12-27 Arc had two tokens called USDC worth a fraction of a cent, so one
 * that takes a symbol from the other two lists has to be worth about the same.
 *
 *   node tools/token-list.mjs       writes data/tokens.json, about a minute
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowserModules } from './browser-modules.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'tokens.json');
const LISTS = ['https://tokens.uniswap.org', 'https://tokens.pancakeswap.finance/pancakeswap-extended.json'];
const CHAIN_ID = { eth: 1, base: 8453, bsc: 56, arbitrum: 42161, optimism: 10, polygon_pos: 137,
  robinhood: 4663, hyperevm: 999, monad: 143, arc: 5042, avax: 43114, plasma: 9745, 'x-layer': 196, ink: 57073,
  xdai: 100, mantle: 5000, 'world-chain': 480, unichain: 130, berachain: 80094, linea: 59144, celo: 42220,
  sonic: 146, zksync: 324, soneium: 1868, scroll: 534352, opbnb: 204 };
const GECKO = Object.assign(Object.fromEntries(Object.keys(CHAIN_ID).slice(6).map((c) => [c, c])), { avax: 'avalanche' });

const LP = loadBrowserModules(['util', 'positions', 'tokens'], { fetch: globalThis.fetch });

// Receipts and debts from lending markets. The page reads those as loans, not as tokens.
const loans = JSON.parse(await readFile(join(dirname(OUT), 'lending.json'), 'utf8')).chains;
const receipts = new Set(Object.entries(loans).flatMap(([c, l]) =>
  l.flatMap((p) => p.markets.flatMap((m) => m.slice(3).map((a) => c + ':' + a)))));

const all = (await Promise.all(LISTS.map(async (u) => {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`${u} returned HTTP ${r.status}`);
  return (await r.json()).tokens;
}))).flat();

// One at a time, because CoinGecko turns away twenty at once.
const gecko = {};
for (const [chain, name] of Object.entries(GECKO)) {
  for (let go = 0; ; go++) {
    const r = await fetch(`https://tokens.coingecko.com/${name}/all.json`);
    if (r.ok) { gecko[chain] = (await r.json()).tokens; break; }
    if (r.status !== 429 || go === 3) throw new Error(`${chain}: the CoinGecko list returned HTTP ${r.status}`);
    await new Promise((s) => setTimeout(s, 8000));
  }
  await new Promise((s) => setTimeout(s, 400));
}

/** What each symbol on the two careful lists is worth, wherever it is. */
const LLAMA = { eth: 'ethereum', base: 'base', bsc: 'bsc', arbitrum: 'arbitrum' };
const worth = new Map();
const careful = all.flatMap((t) => { const c = Object.keys(LLAMA).find((k) => CHAIN_ID[k] === t.chainId);
  return c && /^0x[0-9a-f]{40}$/i.test(t.address) ? [[LLAMA[c] + ':' + t.address.toLowerCase(), t.symbol.toUpperCase()]] : []; });
for (let i = 0; i < careful.length; i += 480) {
  await Promise.all([0, 1, 2, 3, 4, 5].map(async (k) => {
    const part = careful.slice(i + k * 80, i + k * 80 + 80);
    if (!part.length) return;
    const r = await fetch('https://coins.llama.fi/prices/current/' + part.map((p) => p[0]).join(','));
    if (!r.ok) throw new Error('reference prices returned HTTP ' + r.status);
    const { coins } = await r.json();
    for (const [key, symbol] of part) if (coins[key] && coins[key].confidence >= 0.9) worth.set(symbol, (worth.get(symbol) || []).concat(coins[key].price));
  }));
}
if (worth.size < 300) throw new Error('too few reference prices to tell a copy from the real one');
const copy = (symbol, usd) => { const w = worth.get(symbol.toUpperCase()); return !!w && !w.some((v) => usd > v / 2 && usd < v * 2); };

const chains = {};
await Promise.all(Object.entries(CHAIN_ID).map(async ([chain, id]) => {
  const by = new Map(), same = LP.tokens.NATIVE[chain].same;
  for (const t of all.concat(gecko[chain] || [])) {
    const a = String(t.address).toLowerCase();
    if (t.chainId !== id || !/^0x[0-9a-f]{40}$/.test(a) || a === same || by.has(a) || receipts.has(chain + ':' + a)) continue;
    if (!/^[\x21-\x7e]{1,24}$/.test(t.symbol)) continue;
    by.set(a, [a, t.symbol, t.decimals]);
  }
  let list = [...by.values()];
  if (GECKO[chain]) {
    const usd = await LP.positions.tokenPrices(chain, list.map((t) => t[0]));
    list = list.filter((t) => usd[t[0]]);
    const vetted = new Set(all.filter((t) => t.chainId === id).map((t) => String(t.address).toLowerCase()));
    const fake = list.filter((t) => !vetted.has(t[0]) && copy(t[1], usd[t[0]].usd));
    if (fake.length) console.log(`${chain}: ${fake.length} use another token's symbol: ${fake.slice(0, 12).map((t) => t[1]).join(', ')}`);
    list = list.filter((t) => !fake.includes(t));
  }
  const dec = await LP.tokens.multicall(chain, list.map(([to]) => ({ to, data: '0x313ce567' })));
  /*
   * Some chains give their own coin a token address too, and listing it would count it twice. It is
   * the one whose balance always equals the coin's, so ask about an address that holds plenty: the
   * contract that wraps the coin.
   */
  const rich = LP.tokens.NATIVE[chain].wrapped, who = '0x70a08231' + rich.slice(2).padStart(64, '0');
  const [coin, ...held] = await LP.tokens.multicall(chain, [{ to: '0xcA11bde05977b3631167028862bE2a173976CA11',
    data: '0x4d2301cc' + rich.slice(2).padStart(64, '0') }].concat(list.map(([to]) => ({ to, data: who }))));
  const mirror = (i) => coin > 0n && held[i] !== null && held[i] === coin;
  const good = list.filter((t, i) => dec[i] !== null && Number(dec[i]) === t[2] && !mirror(i));
  list.forEach((t, i) => { if (mirror(i)) console.log(`${chain}: ${t[1]} ${t[0]} is the chain's own coin`); });
  console.log(`${chain}: ${good.length} kept, ${list.length - good.length} dropped`,
    list.filter((t) => !good.includes(t)).slice(0, 8).map((t) => t[1]).join(', '));
  if (good.length < list.length * 0.8) throw new Error(`${chain}: too many dropped to trust this run`);
  chains[chain] = good.sort((a, b) => a[0] < b[0] ? -1 : 1);
}));

const ordered = Object.fromEntries(Object.keys(CHAIN_ID).map((c) => [c, chains[c]]));
await writeFile(OUT, JSON.stringify({ asOf: new Date().toISOString().slice(0, 10),
  // The coin itself, where it has a token address. Not on the lists, but certainly genuine.
  own: Object.fromEntries(Object.keys(CHAIN_ID).filter((c) => LP.tokens.NATIVE[c].same).map((c) => [c, LP.tokens.NATIVE[c].same])),
  chains: ordered })
  .replace(/\],\[/g, '],\n[') + '\n');
console.log('wrote', OUT);
