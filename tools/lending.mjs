/*
 * What can be lent and borrowed on Aave, Venus and Moonwell, and the tokens that record it.
 *
 * Each market gives a lender a receipt token and a borrower a debt, and neither shows up in a
 * plain token list. This asks each protocol for its markets, so the wallet page only has to ask
 * for balances. Prices are not stored: the page reads the protocol's own.
 *
 *   node tools/lending.mjs       writes data/lending.json, a few seconds
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowserModules } from './browser-modules.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'lending.json');
const LP = loadBrowserModules(['util', 'positions', 'tokens'], { fetch: globalThis.fetch });
const { padAddr, word, toBig } = LP.positions._enc;
const ask = (chain, calls) => LP.tokens.multicall(chain, calls);
const address = (v) => (v === null ? null : '0x' + v.toString(16).padStart(40, '0'));

const L2 = '0x794a61358d6845594f94dc1db02a252b5b4814ad';
const AAVE = {
  eth: '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2', base: '0xa238dd80c259a72e81d7e4664a9801593f98d1c5',
  bsc: '0x6807dc923806fe8fd134338eabca509979a7e0cb', arbitrum: L2, optimism: L2, polygon_pos: L2,
  // The rest are from Aave's own address book, github.com/aave-dao/aave-address-book.
  avax: L2, linea: '0xc47b8c00b0f69a36fa203ffeac0334874574a8ac', scroll: '0x11fcfe756c05ad438e312a7fd934381537d3cffe',
  sonic: '0x5362dbb1e601abf3a4c14c22ffeda64042e5eaa3', celo: '0x3e59a31363e2ad014dcbc521c4a0d5757d9f3402',
  mantle: '0x458f293454fe0d67ec0655f3672301301dd51422', xdai: '0xb50201558b00496a145fe76f7424749556e326d8',
  ink: '0x2816cf15f6d2a220e789aa011d5ee4eb6c47feba', soneium: '0xdd3d7a7d03d9fd9ef45f3e587287922ef65ca38b',
  zksync: '0x78e30497a3c7527d953c6b1e3541b021a98ac43c', 'x-layer': '0xe3f3caefdd7180f884c01e57f65df979af84f116',
  monad: '0x69a5f9ad4f96ebf0a0c792dd42a01cc5c0102fef', plasma: '0x925a2a7214ed92428b5b1b090f80b25700095e12'
};
const NAMED = { ink: 'Tydro' };      // Aave's contracts, run under another name
const COMPOUND = {
  bsc: [{ name: 'Venus', comptroller: '0xfd36e2c2a6789db23113685031d7f16329158384' }],
  base: [{ name: 'Moonwell', comptroller: '0xfbb21d0380bee3312b33c4353c8936a0f13ef26c' }],
  optimism: [{ name: 'Moonwell', comptroller: '0xca889f40aae37fff165bccf69aef1e82b5c511b9' }]
};

const list = (hex) => Array.from({ length: Number(toBig(word(hex, 1))) }, (_, i) => address(toBig(word(hex, 2 + i))));
async function raw(chain, to, data) {
  const [r] = await LP.positions.batchCall(chain, [{ to, data }]);
  if (!r) throw new Error(`${chain} ${to} did not answer ${data}`);
  return r;
}
async function named(chain, tokens) {
  const real = tokens.filter(Boolean);
  const symbols = await LP.positions.resolveSymbols(chain, real);
  const dec = await ask(chain, real.map((to) => ({ to, data: '0x313ce567' })));
  return Object.fromEntries(real.map((a, i) => {
    if (dec[i] === null) throw new Error(`${chain} ${a}: no decimals`);
    return [a, [symbols[a], Number(dec[i])]];
  }));
}

async function aave(chain, pool) {
  const assets = list(await raw(chain, pool, '0xd1946dbc'));
  const provider = address(toBig(word(await raw(chain, pool, '0x0542975c'), 0)));
  const oracle = address(toBig(word(await raw(chain, provider, '0xfca513a8'), 0)));
  const data = await LP.positions.batchCall(chain, assets.map((a) => ({ to: pool, data: '0x35ea6a75' + padAddr(a) })), 15);
  if (data.includes(null)) throw new Error(`${chain} Aave: some reserves did not answer`);
  const n = await named(chain, assets);
  return { name: NAMED[chain] || 'Aave v3', kind: 'aave', pool, oracle, markets: assets.map((a, i) =>
    [...n[a], a, address(toBig(word(data[i], 8))), address(toBig(word(data[i], 10)))]) };
}

async function compound(chain, { name, comptroller }) {
  const markets = list(await raw(chain, comptroller, '0xb0772d0b'));
  const oracle = address(toBig(word(await raw(chain, comptroller, '0x7dc0d1d0'), 0)));
  // The market for the chain's own coin has no underlying token to name.
  const under = (await ask(chain, markets.map((to) => ({ to, data: '0x6f307dc3' })))).map(address);
  const n = await named(chain, [...new Set(under)]);
  const coin = LP.tokens.NATIVE[chain];
  const out = { name, kind: 'compound', pool: comptroller, oracle,
    markets: markets.map((m, i) => (under[i] ? [...n[under[i]], under[i], m] : [coin.symbol, 18, coin.wrapped, m])) };
  if (name === 'Venus') out.vai = address(toBig(word(await raw(chain, comptroller, '0x9254f5e5'), 0)));
  return out;
}

const before = await readFile(OUT, 'utf8').then(JSON.parse).catch(() => ({ chains: {} }));
const chains = {};
await Promise.all(Object.keys(AAVE).map(async (chain) => {
  const all = await Promise.all([aave(chain, AAVE[chain]), ...(COMPOUND[chain] || []).map((c) => compound(chain, c))]);
  for (const p of all) {
    const was = (before.chains[chain] || []).find((x) => x.pool === p.pool);
    // A market people still have money in does not go away, so fewer means the reading was short.
    if (was && p.markets.length < was.markets.length) throw new Error(`${chain} ${p.name}: fewer markets than last time`);
    console.log(`${chain} ${p.name}: ${p.markets.length} markets`);
  }
  chains[chain] = all;
}));

const ordered = Object.fromEntries(LP.positions.chains().filter((c) => chains[c]).map((c) => [c, chains[c]]));
await writeFile(OUT, JSON.stringify({ asOf: new Date().toISOString().slice(0, 10), chains: ordered }).replace(/\],\[/g, '],\n[') + '\n');
console.log('wrote', OUT);
