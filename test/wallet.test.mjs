/*
 * Tests for the wallet page: token balances, and the day-by-day record.
 *
 * What is guarded hardest is a false fall in value. A chain that did not answer, a price that did
 * not arrive or fees that were collected must never read as money lost.
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { suite, check, near, report } from './harness.mjs';

const root = new URL('../', import.meta.url);
const src = (f) => readFileSync(new URL(f, root), 'utf8');
const list = JSON.parse(src('data/tokens.json'));

function load(files, over = {}) {
  const mem = {};
  const box = Object.assign({ console, setTimeout: (f) => { f(); }, mem,
    localStorage: { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; }, removeItem: (k) => { delete mem[k]; } },
    fetch: async () => { throw new Error('offline'); } }, over);
  box.window = box;
  vm.createContext(box);
  for (const f of files) vm.runInContext(src(`js/${f}.js`), box, { filename: f });
  return box;
}
const pad = (v) => BigInt(v).toString(16).padStart(64, '0');
const OWNER = '0x' + '1'.repeat(40);

suite('tokens — the bundled list');
{
  const chains = Object.keys(load(['util', 'positions']).LP.positions.RPC);
  check('every chain that is read has a list', chains.every((c) => (list.chains[c] || []).length > 50));
  const rows = Object.entries(list.chains).flatMap(([c, l]) => l.map((t) => [c, ...t]));
  check('each entry is an address, a symbol and its decimals',
    rows.every(([, a, s, d]) => /^0x[0-9a-f]{40}$/.test(a) && /^[\x21-\x7e]{1,24}$/.test(s) && d >= 0 && d <= 36));
  check('no token is listed twice on a chain', new Set(rows.map((r) => r[0] + r[1])).size === rows.length);
  check('the chain coin is not also listed as a token', !rows.some((r) => /^0x0+1010$|^0xdeaddead/.test(r[1])));
}

suite('tokens — many balances in one call');
{
  const { LP } = load(['util', 'positions', 'tokens']);
  const T = LP.tokens;
  const hex = T.encode([{ to: OWNER, data: '0x70a08231' + pad(5) }, { to: OWNER, data: '0x313ce567' }]);
  check('it calls aggregate3', hex.startsWith('0x82ad56cb'));
  const w = (i) => BigInt('0x' + hex.slice(10 + i * 64, 74 + i * 64));
  check('the second entry starts where the first one ends', w(2) === 64n && w(3) === 64n + 6n * 32n);
  check('failure is allowed, so one broken token cannot sink the rest', w(5) === 1n);
  // One good answer, one revert, one that returned nothing.
  const good = pad(1) + pad(64) + pad(32) + pad(777), bad = pad(0) + pad(64) + pad(0), empty = pad(1) + pad(64) + pad(0);
  const answer = '0x' + pad(32) + pad(3) + pad(96) + pad(96 + 128) + pad(96 + 128 + 96) + good + bad + empty;
  const got = T.decode(answer, 3);
  check('answers line up with questions', got[0] === 777n && got[1] === null && got[2] === null);
  let threw = false;
  try { T.decode(answer, 4); } catch { threw = true; }
  check('an answer of the wrong length is refused', threw);
}

suite('tokens — a wallet, priced');
{
  const A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40), C = '0x' + 'c'.repeat(40);
  const known = [[A, 'AAA', 6], [B, 'BBB', 18]];
  let priceCalls = [], failPrices = false;
  const box = load(['util', 'positions', 'tokens'], { fetch: async (url, o) => {
    if (!String(url).includes('dexscreener')) throw new Error('unexpected ' + url);
    priceCalls.push(url);
    if (failPrices) return { ok: false, status: 429 };
    const pair = (b, q, usd, native, liq) => ({ baseToken: { address: b }, quoteToken: { address: q }, priceUsd: String(usd), priceNative: String(native), liquidity: { usd: liq } });
    // B is left out of the bulk answer, as DexScreener does, and C has a market of $50.
    if (url.includes(',')) return { ok: true, json: async () => [pair(C, '0x9', 1000, 1, 50)] };
    if (url.includes(B)) return { ok: true, json: async () => [pair(B, '0x9', 3, 1, 1e6)] };
    if (url.includes(A)) return { ok: true, json: async () => [pair('0x8', A, 500, 250, 1e6)] };
    return { ok: true, json: async () => [] };
  } });
  const { LP } = box;
  // Coin, then A, B and C balances, then C's decimals.
  LP.positions.batchCall = async () => { throw new Error('unused'); };
  const answers = [0n, 5000000n, 2n * 10n ** 18n, 10n ** 18n, 18n];
  LP.positions.batchCall = async (chain, calls) => calls.map(() => {
    let at = answers.length * 32, heads = '', body = '';
    for (const v of answers) { heads += pad(at); const it = pad(1) + pad(64) + pad(32) + pad(v); at += it.length / 2; body += it; }
    return '0x' + pad(32) + pad(answers.length) + heads + body;
  });
  const r = await LP.tokens.readChain('base', OWNER, [{ address: C, symbol: 'CCC' }, { address: A, symbol: 'AAA' }], known);
  const by = Object.fromEntries(r.tokens.map((t) => [t.symbol, t]));
  check('a zero balance is not a row', r.tokens.length === 3 && !by.ETH);
  near('a token priced only as the other side of a market', by.AAA.valueUsd, 5 * 2, 1e-9);
  near('a token the bulk answer left out is asked for again', by.BBB.valueUsd, 6, 1e-9);
  check('a price from a $50 market is not believed', by.CCC.valueUsd === null && by.CCC.amount === 1);
  check('a pool token already on the list is not counted twice', r.tokens.filter((t) => t.symbol === 'AAA').length === 1);
  failPrices = true;
  const f = await LP.tokens.readChain('base', OWNER, [], known.slice(0, 1).concat([[B, 'BBB', 18], [C, 'CCC', 18], [OWNER, 'D', 18]]));
  check('missing prices are reported', f.errors.length > 0 && f.tokens.every((t) => t.valueUsd === null));
  LP.positions.batchCall = async (c, calls) => calls.map(() => null);
  let err = null;
  await LP.tokens.readChain('base', OWNER, [], known).catch((e) => { err = e; });
  check('a chain that gives no answer is an error, not an empty wallet', /could not be read/.test(err && err.message));
}

suite('history — one row a day');
{
  const { LP } = load(['util', 'history']);
  const H = LP.history, day = (n, h = 12) => new Date(2026, 11, n, h).getTime();
  H.record(OWNER, { pools: 100, fees: 1, tokens: 10 }, [], day(1, 9));
  H.record(OWNER, { pools: 120, fees: 2, tokens: 10 }, [], day(1, 21));
  check('the last reading of a day wins', H.rows(OWNER).length === 1 && H.rows(OWNER)[0].total === 132);
  H.record(OWNER, null, [], day(2));
  check('an incomplete reading writes no day', H.rows(OWNER).length === 1);
  H.record(OWNER, { pools: 90, fees: 0, tokens: 10 }, [], day(10));
  H.record(OWNER, { pools: 95, fees: 0, tokens: 10 }, [], day(3));
  check('days come back in order', H.rows(OWNER).map((r) => r.day).join() === '2026-12-01,2026-12-03,2026-12-10');
  check('the day is the reader\'s own', H.dayOf(new Date(2026, 0, 5, 23, 59).getTime()) === '2026-01-05');
  check('another address has its own record', H.rows('0x2').length === 0);
  check('the download has a header and every day', H.csv(OWNER).trim().split('\n').length === 4);
  H.record('0x2', { pools: 1, fees: 0, tokens: 0 }, [], day(1));
  H.clear(OWNER);
  check('forgetting one address leaves the other', H.rows(OWNER).length === 0 && H.rows('0x2').length === 1);
  const t = H.ticks(98010, 98060);
  check('the axis covers the data in even steps', t[0] <= 98010 && t[t.length - 1] >= 98060 && t.length <= 6);
  check('and does not loop forever on a flat line', H.ticks(5, 5).length < 10 && H.ticks(0, 0).length < 10);
}
{
  const { LP } = load(['util', 'history'], { localStorage: { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem() {} } });
  check('a browser that refuses to save says so', LP.history.record(OWNER, { pools: 1, fees: 0, tokens: 0 }, [], Date.now()) === false &&
    /not letting the page save/.test(LP.history.render(OWNER, null)));
}

suite('history — a position against holding');
{
  const { LP } = load(['util', 'history']);
  const H = LP.history, day = (n) => new Date(2026, 11, n, 12).getTime();
  const pos = (o) => Object.assign({ chain: 'base', manager: '0xAB', tokenId: '7', liquidity: '100', amount0: 1, amount1: 2000,
    fees0: 0, fees1: 0, usd0: 2000, usd1: 1, price: 2000 }, o);
  const total = { pools: 1, fees: 0, tokens: 0 };
  H.record(OWNER, total, [pos({ fees1: 5 })], day(1));
  check('the first day has nothing to compare', H.versus(OWNER, pos({ fees1: 5 }), day(1)) === null);
  // The price rises a fifth: the pool has sold some of token 0. Fees went from 5 to 25.
  const later = pos({ amount0: 0.9, amount1: 2219, fees1: 25, usd0: 2400 });
  H.record(OWNER, total, [later], day(2));
  const v = H.versus(OWNER, later, day(2));
  near('holding is the first amounts at today\'s prices', v.usd, (0.9 * 2400 + 2219 + 20) - (2400 + 2000), 1e-9);
  near('only fees earned since then count', v.fees, 20, 1e-9);
  // Collected, then 3 more built up.
  const collected = pos({ amount0: 0.9, amount1: 2219, fees1: 3, usd0: 2400 });
  H.record(OWNER, total, [collected], day(3));
  near('collecting fees does not look like losing them', H.versus(OWNER, collected, day(3)).fees, 23, 1e-9);
  H.record(OWNER, null, [pos({ fees1: 9, amount0: 0.9, amount1: 2219, usd0: 2400 })], day(4));
  near('an incomplete day still carries the positions it read', H.versus(OWNER, pos({ fees1: 9, usd0: 2400 }), day(4)).fees, 29, 1e-9);
  const more = pos({ liquidity: '200' });
  check('adding liquidity starts the comparison again', H.versus(OWNER, more, day(5)) === null);
  H.record(OWNER, total, [more], day(5));
  check('and it counts from that day', H.versus(OWNER, more, day(6)).since === day(5));
  check('no price means no comparison', H.versus(OWNER, pos({ liquidity: '200', usd0: null }), day(6)) === null);
  H.record(OWNER, total, [pos({ tokenId: '8', fees0: undefined })], day(7));
  check('a closed position is dropped', H.versus(OWNER, more, day(8)) === null);
}

suite('wallet — the page');
{
  const page = src('book.html');
  const at = (f) => page.indexOf(`js/${f}.js`);
  check('scripts load before the panel that needs them', ['wallet', 'positions', 'tokens', 'history'].every((f) => at(f) > 0 && at(f) < at('scanui')));
  check('the only wallet request in the code is the address', (['wallet', 'scanui', 'tokens', 'history', 'positions'].map((f) => src(`js/${f}.js`)).join('')
    .match(/method: 'eth_(?!call)[A-Za-z]+'/g) || []).join() === "method: 'eth_requestAccounts'");
}

report();
