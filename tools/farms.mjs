/*
 * Aero's farms, and the Aerodrome and Velodrome ones it replaced.
 *
 * Staking hands the position to the pool's own farm, and no contract lists which farms an address
 * is in, so the wallet page has to ask each one. This finds them: every pool in each factory, then
 * the farm that pool names. A farm that closed takes no new positions, so an old one is kept only
 * while it still holds somebody's.
 *
 *   node tools/farms.mjs       writes data/farms.json, about a minute
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowserModules } from './browser-modules.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'farms.json');
const LP = loadBrowserModules(['util', 'positions', 'tokens'], { fetch: globalThis.fetch });
const { padAddr, padNum, word, toBig } = LP.positions._enc;
const ask = (chain, calls) => LP.tokens.multicall(chain, calls);
const address = (v) => v === null ? null : '0x' + v.toString(16).padStart(40, '0');

async function farmsOf(chain, m) {
  const [n] = await LP.positions.batchCall(chain, [{ to: m.factory, data: '0xefde4e64' }]);
  if (!n) throw new Error(`${chain} ${m.name}: the factory did not answer`);
  const count = Number(toBig(word(n, 0)));
  const pools = await ask(chain, Array.from({ length: count }, (_, i) => ({ to: m.factory, data: '0x41d1de97' + padNum(i) })));
  if (pools.includes(null)) throw new Error(`${chain} ${m.name}: some pools did not answer`);
  let farms = (await ask(chain, pools.map((p) => ({ to: address(p), data: '0xa6f19c84' })))).map(address)
    .filter((a) => a && !/^0x0+$/.test(a));
  if (m.closed) {
    const held = await ask(chain, farms.map((f) => ({ to: m.address, data: '0x70a08231' + padAddr(f) })));
    farms = farms.filter((f, i) => held[i] > 0n);
  }
  console.log(`${chain} ${m.name}${m.closed ? ' (closed)' : ''}: ${count} pools, ${farms.length} farms`);
  return { manager: m.address.toLowerCase(), farms: [...new Set(farms)].sort() };
}

const before = await readFile(OUT, 'utf8').then(JSON.parse).catch(() => ({ chains: {} }));
const chains = {};
await Promise.all(LP.positions.chains().map(async (chain) => {
  const list = [];
  for (const m of LP.positions.MANAGERS[chain].filter((x) => x.slipstream)) {
    const now = await farmsOf(chain, m);
    const was = (before.chains[chain] || []).find((x) => x.manager === now.manager);
    // Farms are never deleted, so an open exchange losing some means the reading was short.
    if (was && !m.closed && now.farms.length < was.farms.length) throw new Error(`${chain} ${m.name}: fewer farms than last time`);
    list.push(now);
  }
  if (list.length) chains[chain] = list;
}));

const ordered = Object.fromEntries(LP.positions.chains().filter((c) => chains[c]).map((c) => [c, chains[c]]));
await writeFile(OUT, JSON.stringify({ asOf: new Date().toISOString().slice(0, 10), chains: ordered }).replace(/","/g, '",\n"') + '\n');
console.log('wrote', OUT);
