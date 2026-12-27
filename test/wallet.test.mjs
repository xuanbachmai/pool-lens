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
  shared = box;
  vm.createContext(box);
  for (const f of files) vm.runInContext(src(`js/${f}.js`), box, { filename: f });
  return box;
}
const pad = (v) => BigInt(v).toString(16).padStart(64, '0');
const OWNER = '0x' + '1'.repeat(40);
let shared = null;
const localStorageOf = () => shared.mem['poollens.history.v1'];
const setStorage = (LP, v) => { shared.mem['poollens.history.v1'] = v; };

suite('tokens — the bundled list');
{
  const chains = Object.keys(load(['util', 'positions']).LP.positions.RPC);
  check('every chain that is read has a list', chains.every((c) => (list.chains[c] || []).length >= 8) &&
    ['eth', 'base', 'bsc', 'arbitrum', 'polygon_pos', 'avax', 'robinhood'].every((c) => list.chains[c].length > 150));
  const coin = load(['util', 'positions', 'tokens']).LP.tokens.NATIVE;
  check("a chain's own coin is not on its list as well, where it would count twice", chains.every((c) =>
    !coin[c].same || !list.chains[c].some((t) => t[0] === coin[c].same)));
  const rows = Object.entries(list.chains).flatMap(([c, l]) => l.map((t) => [c, ...t]));
  check('each entry is an address, a symbol and its decimals',
    rows.every(([, a, s, d]) => /^0x[0-9a-f]{40}$/.test(a) && /^[\x21-\x7e]{1,24}$/.test(s) && d >= 0 && d <= 36));
  check('nothing but the coin itself is called USDC on Arc, where the copies are worth nothing',
    !list.chains.arc.some((t) => t[1].toUpperCase() === 'USDC') && list.own.arc === coin.arc.same);
  check('no token is listed twice on a chain', new Set(rows.map((r) => r[0] + r[1])).size === rows.length);
  check('the chain coin is not also listed as a token', !rows.some((r) => /^0x0+1010$|^0x(dead){9}0000$/.test(r[1])));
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

suite('history — farm rewards');
{
  const { LP } = load(['util', 'history']);
  const H = LP.history, day = (n) => new Date(2026, 11, n, 12).getTime();
  const pos = (o) => Object.assign({ chain: 'base', manager: '0xAB', tokenId: '7', liquidity: '100', amount0: 1, amount1: 2000,
    fees0: 0, fees1: 0, usd0: 2000, usd1: 1, price: 2000, rewards: 0, rewardUsd: 0.5 }, o);
  const total = { pools: 1, fees: 0, tokens: 0 };
  H.record(OWNER, total, [pos({ rewards: 10 })], day(1));
  H.record(OWNER, total, [pos({ rewards: 50 })], day(2));
  near('rewards count for the position, in dollars', H.versus(OWNER, pos({ rewards: 50 }), day(2)).usd, 20, 1e-9);
  H.record(OWNER, total, [pos({ rewards: 4 })], day(3));
  near('claiming them does not look like losing them', H.versus(OWNER, pos({ rewards: 4 }), day(3)).usd, 22, 1e-9);
  H.record(OWNER, total, [pos({ rewards: null })], day(4));
  near('a reward that could not be read changes nothing', H.versus(OWNER, pos({ rewards: 4 }), day(4)).usd, 22, 1e-9);
  // Written by the version before rewards were read.
  const all = JSON.parse(localStorageOf(LP)), s = Object.values(all[OWNER].seen)[0];
  delete s.r; delete s.er;
  setStorage(LP, JSON.stringify(all));
  H.record(OWNER, total, [pos({ rewards: 90 })], day(5));
  {
    const OWNER = '0x' + '7'.repeat(40);
    const day1 = { pools: 1, fees: 0, tokens: 0, lending: 0, chains: 6 };
    H.record(OWNER, day1, [], day(1)); H.record(OWNER, Object.assign({}, day1, { chains: 26, pools: 9 }), [], day(2));
    H.record(OWNER, Object.assign({}, day1, { chains: 26, pools: 9 }), [], day(3));
    check('reading more chains is said, so the rise is not taken for a gain', /more chains and exchanges are read/.test(H.render(OWNER)));
    H.clear(OWNER);
    H.record(OWNER, day1, [], day(1)); H.record(OWNER, day1, [], day(2));
    check('and not said when nothing changed', !/more chains and exchanges are read/.test(H.render(OWNER)));
    H.clear(OWNER);
  }
  near('rewards from before they were first read are not claimed as new', H.versus(OWNER, pos({ rewards: 90 }), day(5)).usd, 0, 1e-9);
}

suite('farms — positions staked in Aero');
{
  const farms = JSON.parse(src('data/farms.json'));
  const P0 = load(['util', 'positions']).LP.positions;
  check('every listed farm belongs to an exchange the scanner knows', Object.entries(farms.chains).every(([c, l]) =>
    l.every((f) => P0.MANAGERS[c].some((m) => m.slipstream && m.address.toLowerCase() === f.manager))));
  check('and every such exchange has farms listed', Object.entries(P0.MANAGERS).every(([c, l]) =>
    l.filter((m) => m.slipstream).every((m) => farms.chains[c].some((f) => f.manager === m.address.toLowerCase() && f.farms.length))));
  check('farm addresses are addresses, once each', Object.values(farms.chains).every((l) => {
    const a = l.flatMap((f) => f.farms); return new Set(a).size === a.length && a.every((x) => /^0x[0-9a-f]{40}$/.test(x)); }));

  const { LP } = load(['util', 'positions', 'tokens']);
  const P = LP.positions;
  const F1 = '0x' + '1a'.repeat(20), F2 = '0x' + '2b'.repeat(20), F3 = '0x' + '3c'.repeat(20);
  const aero = P.MANAGERS.base.find((m) => m.name === 'Aero').address.toLowerCase();
  const gone = P.MANAGERS.base.find((m) => m.closed).address.toLowerCase();
  LP.tokens.multicall = async (c, calls) => calls.map((x) => (x.to === F2 ? 0n : 1n));
  const position = '0x' + [0, 0, 10, 11, 100, 100, 200, 5000, 0, 0, 0, 0].map(pad).join('');
  P.RPC.base = 'x';
  const real = load(['util', 'positions', 'tokens'], { fetch: async (u, o) => ({ ok: true, status: 200, json: async () =>
    JSON.parse(o.body).map((c) => ({ id: c.id, result: c.params[0].data.startsWith('0x4b937763')
      ? '0x' + pad(32) + pad(1) + pad(c.params[0].to === F1 ? 77 : 88) : position })) }) });
  real.LP.tokens.multicall = LP.tokens.multicall;
  const got = await real.LP.positions.scanFarms('base', OWNER, [{ manager: aero, farms: [F1, F2] }, { manager: gone, farms: [F3] }]);
  check('only farms holding something are read', got.map((p) => p.tokenId).join() === '77,88');
  check('the farm is the holder and keeps the fees', got[0].staked && got[0].holder === F1 && got[0].feesToFarm);
  check('an open farm is asked for a list of ids', got[0].reward.call.data === '0xd942be03' + pad(BigInt(OWNER)) + pad(64) + pad(1) + pad(77));
  check('a closed one for a single id, in the old token', got[1].closed === '2026-10-22' &&
    got[1].reward.call.data === '0x3e491d47' + pad(BigInt(OWNER)) + pad(88) && got[1].reward.symbol === 'old AERO');
  check('its manager is the one that issued the position', got[0].manager.toLowerCase() === aero && got[1].manager.toLowerCase() === gone);
}

suite('nodes — a second one is asked when the first fails');
{
  const asked = [];
  const { LP } = load(['util', 'positions'], { fetch: async (u, o) => { asked.push(u);
    if (/publicnode/.test(u)) throw new Error('down');
    return { ok: true, status: 200, json: async () => JSON.parse(o.body).map((c) => ({ id: c.id, result: '0x' + pad(9) })) }; } });
  const r = await LP.positions.batchCall('base', [{ to: OWNER, data: '0x' }]);
  check('Base answers through the other node', r[0] === '0x' + pad(9) && asked.length === 2);
  let err = null;
  await LP.positions.batchCall('optimism', [{ to: OWNER, data: '0x' }]).catch((e) => { err = e; });
  check('a chain with one node still reports the failure', /Could not reach/.test(err && err.message));
  const csp = src('vercel.json');
  check('the security policy allows every node', ['base-rpc.publicnode.com', 'mainnet.base.org', 'bsc-rpc.publicnode.com',
    'bsc-dataseed.binance.org'].every((h) => csp.includes('https://' + h)) &&
    Object.values(LP.positions.RPC).concat(Object.values(LP.positions.BACKUP)).every((u) => csp.includes(new URL(u).origin)) &&
    csp.includes('https://coins.llama.fi'));
}

suite('lending — the bundled list');
{
  const d = JSON.parse(src('data/lending.json'));
  const { LP } = load(['util', 'positions', 'tokens', 'lending']);
  check('the large chains have a lending market, and none is listed for a chain that is not read',
    ['eth', 'base', 'bsc', 'arbitrum', 'optimism', 'polygon_pos', 'avax'].every((c) => (d.chains[c] || []).length) &&
    Object.keys(d.chains).every((c) => LP.positions.chains().includes(c)));
  const all = Object.values(d.chains).flat();
  check('Aave markets name a receipt and a debt token, the others one of each', all.every((p) =>
    p.markets.every((m) => m.length === (p.kind === 'aave' ? 5 : 4) && m.slice(2).every((a) => /^0x[0-9a-f]{40}$/.test(a) && !/^0x0+$/.test(a)) &&
      m[0] && m[1] >= 0 && m[1] <= 36)));
  const receipts = LP.lending.receipts(d);
  check('no receipt is also on the token list, where it would count twice', Object.entries(list.chains).every(([c, l]) =>
    l.every((t) => !receipts.has(c + ':' + t[0]))));
}

suite('lending — what is owed');
{
  const { LP } = load(['util', 'positions', 'tokens', 'lending']);
  const a = (c) => '0x' + c.repeat(40);
  const aave = { name: 'Aave v3', kind: 'aave', pool: a('a'), oracle: a('b'), markets: [['USDC', 6, a('1'), a('2'), a('3')], ['WETH', 18, a('4'), a('5'), a('6')]] };
  const venus = { name: 'Venus', kind: 'compound', pool: a('c'), oracle: a('d'), vai: a('e'), markets: [['USDT', 18, a('7'), a('8')]] };
  let answer, account;
  LP.tokens.multicall = async (c, calls) => calls.map((x) => { const k = x.to[2] + ':' + x.data.slice(0, 10) + (x.to === a('b') ? x.data.slice(-1) : ''); return k in answer ? answer[k] : 0n; });
  LP.positions.batchCall = async (c, calls) => calls.map((x) => (account[x.to[2]] ? '0x' + account[x.to[2]].map(pad).join('') : null));

  // 2 ether at $2,000 against $1,000 of USDC, with 80% of the ether counting: health factor 3.2.
  answer = { '5:0x70a08231': 2n * 10n ** 18n, '3:0x70a08231': 1000n * 10n ** 6n, 'b:0xb3596f071': 10n ** 8n, 'b:0xb3596f074': 2000n * 10n ** 8n };
  account = { a: [4000n * 10n ** 8n, 1000n * 10n ** 8n, 0, 8000, 7500, 32n * 10n ** 17n], c: [0, 0, 0] };
  let r = await LP.lending.readChain('bsc', OWNER, [aave, venus]);
  check('a protocol with nothing in it is not a row', r.accounts.length === 1 && !r.errors.length);
  near('what is owed comes off what is lent', r.accounts[0].netUsd, 3000, 1e-6);
  near('the fall before liquidation follows from the health factor', r.accounts[0].cushion, (1 - 1 / 3.2) * 100, 1e-9);
  account.a[1] = 2000n * 10n ** 8n;
  r = await LP.lending.readChain('bsc', OWNER, [aave, venus]);
  check('a debt Aave counts and the list does not is reported', /more debt/.test(r.errors.join()));

  // Shares worth 1.5 each, and VAI on top of the debt.
  answer = { '8:0x70a08231': 200n * 10n ** 18n, '8:0x182df0f5': 15n * 10n ** 17n, '8:0x95dd9193': 100n * 10n ** 18n, 'd:0xfc57d4df': 10n ** 18n, 'e:0x78c2f922': 20n * 10n ** 18n };
  account = { a: [0, 0, 0, 0, 0, 2n ** 256n - 1n], c: [0, 120n * 10n ** 18n, 0] };
  r = await LP.lending.readChain('bsc', OWNER, [aave, venus]);
  const v = r.accounts[0];
  near('a share is worth its exchange rate', v.lentUsd, 300, 1e-9);
  near('minted VAI is a debt', v.owedUsd, 120, 1e-9);
  near('the collateral supports the debt plus what is unused', v.cushion, 50, 1e-9);
  account.c = [0, 0, 30n * 10n ** 18n];
  check('a shortfall leaves no room at all', (await LP.lending.readChain('bsc', OWNER, [aave, venus])).accounts[0].cushion === 0);
  answer['d:0xfc57d4df'] = 0n;
  r = await LP.lending.readChain('bsc', OWNER, [aave, venus]);
  check('a missing price is said, not counted as zero dollars', r.accounts[0].lent[0].valueUsd === null && /no price/.test(r.errors.join()));
  answer['8:0x95dd9193'] = null;
  let err = null;
  await LP.lending.readChain('bsc', OWNER, [aave, venus]).catch((e) => { err = e; });
  check('a debt that could not be read is an error, never a zero', /could not be read/.test(err && err.message));
  check('no debt means no distance to measure', LP.lending.cushion(100, 0) === null && LP.lending.cushion(0, 5) === 0);
}

suite('history — loans');
{
  const { LP } = load(['util', 'history']);
  const H = LP.history, day = (n) => new Date(2026, 11, n, 12).getTime();
  shared.mem['poollens.history.v1'] = JSON.stringify({ [OWNER]: { days: { '2026-12-01': [100, 1, 10] }, seen: {} } });
  check('a day from before loans were read has none, rather than zero', H.rows(OWNER)[0].lending === null && H.rows(OWNER)[0].total === 111);
  H.record(OWNER, { pools: 100, fees: 1, tokens: 60, lending: -50 }, [], day(2));
  near('a loan that arrived as tokens does not make the total grow', H.rows(OWNER)[1].total, 111, 1e-9);
  check('the change of method is stated', /leave out what was lent and owed/.test(H.render(OWNER, null)) && /Not read/.test(H.render(OWNER, null)));
  check('the download leaves that day blank', H.csv(OWNER).split('\n')[1] === '2026-12-01,100,1,10,,111.00');
}

suite('wallet — the page');
{
  const page = src('book.html');
  const at = (f) => page.indexOf(`js/${f}.js`);
  check('scripts load before the panel that needs them', ['wallet', 'positions', 'tokens', 'lending', 'history'].every((f) => at(f) > 0 && at(f) < at('scanui')));
  check('the only wallet request in the code is the address', (['wallet', 'scanui', 'tokens', 'lending', 'history', 'positions'].map((f) => src(`js/${f}.js`)).join('')
    .match(/method: 'eth_(?!call)[A-Za-z]+'/g) || []).join() === "method: 'eth_requestAccounts'");
  // The remembered wallet is read on arrival, so someone pasting another is usually ahead of it.
  const { LP } = load(['util', 'positions', 'tokens', 'history', 'wallet', 'scanui']);
  LP.scanui.state().state = 'scanning';
  check('another address can be asked for while one is being read', !/id="scanGo"[^>]*disabled/.test(LP.scanui.render()) &&
    /scan-progress/.test(LP.scanui.render()));
}

suite('Uniswap v4 — finding what the contract will not list');
{
  /*
   * A made-up chain: a million positions, one created every hundred blocks. The wallet made three,
   * was sent one by someone else, and sold one of its own.
   */
  const HEAD = 1e8, ME = OWNER.toLowerCase(), OTHER = '0x' + '7'.repeat(40);
  const made = [1234, 500000, 999000], sent = { id: 42, block: 77777777 }, sold = { id: 250000, block: 60000000 };
  const born = (id) => id * 100;
  const nextAt = (b) => 1 + Math.floor(b / 100);
  const heldAt = (b) => [...made, sold.id].filter((id) => born(id) <= b).length + (sent.block <= b ? 1 : 0) - (sold.block <= b ? 1 : 0);
  const mine = (id) => made.includes(id) || id === sent.id;
  const A = '0x' + 'a'.repeat(40), ZERO = '0x' + '0'.repeat(40);
  const w = (h, i) => h.slice(i * 64, (i + 1) * 64), big = (h) => BigInt('0x' + h);
  const neg = (n) => BigInt.asUintN(256, BigInt(n)).toString(16).padStart(64, '0');
  let V4, asked = 0, down = false, mute = false;
  const key = () => pad(ZERO) + pad(A) + pad(3000) + pad(60) + pad(0);
  const one = (to, data, block) => {
    const s = data.slice(0, 10), arg = data.slice(10);
    if (s === '0x70a08231') return pad(heldAt(block));
    if (s === '0x75794a3c') return pad(nextAt(block));
    if (s === '0x6352211e') { const id = Number(big(w(arg, 0))); return id < nextAt(HEAD) ? pad(mine(id) ? ME : OTHER) : null; }
    if (s === '0x7ba03aad') {
      const id = V4.keccak(key()), info = (big(id.slice(0, 50)) << 56n) | (BigInt.asUintN(24, 600n) << 32n) | (BigInt.asUintN(24, -600n) << 8n);
      return key() + pad(info);
    }
    if (s === '0x1efeed33') return pad(Number(big(w(arg, 0))) === 1234 ? 0n : 10n ** 18n);
    if (s === '0xc815641c') return pad(1n << 96n) + pad(0) + pad(0) + pad(500);
    // The counter has wrapped round since the position last looked at it.
    if (s === '0x53e9c1fb') return pad(5n * (1n << 128n) / 1000n) + pad(0);
    if (s === '0xdacf1d2f') return pad(10n ** 18n) + neg(-5n * (1n << 128n) / 1000n) + pad(0);
    if (s === '0x313ce567') return pad(18);
    return null;
  };
  const many = (data, block) => {
    const h = data.slice(10), n = Number(big(w(h, 1))), base = 2 * 64;
    const rows = Array.from({ length: n }, (_, i) => {
      const at = base + Number(big(w(h.slice(base), i))) * 2, it = h.slice(at), len = Number(big(w(it, 3)));
      return one('0x' + w(it, 0).slice(24), '0x' + it.slice(256, 256 + len * 2), block);
    });
    let off = n * 32, heads = '', body = '';
    for (const r of rows) { heads += pad(off); const b = r || ''; const it = pad(r ? 1 : 0) + pad(64) + pad(b.length / 2) + b; off += it.length / 2; body += it; }
    return '0x' + pad(32) + pad(n) + heads + body;
  };
  const fetch = async (url, o) => {
    if (/dexscreener/.test(url)) {
      const pair = (b, q, usd, native, quote) => ({ baseToken: { address: b }, quoteToken: { address: q }, priceUsd: String(usd), priceNative: String(native), liquidity: { usd: 1e6, base: 1e3, quote } });
      return { ok: true, status: 200, json: async () => [pair(A, '0x4200000000000000000000000000000000000006', 2000, 1, mute ? 0.0001 : 1e3)] };
    }
    const q = JSON.parse(o.body), past = /mainnet.base|base.drpc/.test(url);
    if (past && down) return { ok: false, status: 500, json: async () => ({}) };
    if (!Array.isArray(q)) {
      asked++;
      if (q.method === 'eth_blockNumber') return { ok: true, status: 200, json: async () => ({ id: 1, result: '0x' + HEAD.toString(16) }) };
      const f = q.params[0], a = parseInt(f.fromBlock, 16), z = parseInt(f.toBlock, 16);
      check('transfers are only asked for in a span every node allows', z - a < 100);
      return { ok: true, status: 200, json: async () => ({ id: 1, result: sent.block >= a && sent.block <= z ? [{ topics: ['', '', '', '0x' + pad(sent.id)] }] : [] }) };
    }
    if (past) asked += q.length;
    return { ok: true, status: 200, json: async () => q.map((c) => {
      const [call, tag] = c.params, block = tag === 'latest' ? HEAD : parseInt(tag, 16);
      const r = call.data.startsWith('0x82ad56cb') ? many(call.data, block) : one(call.to, call.data, block);
      return { jsonrpc: '2.0', id: c.id, result: r === null ? '0x' : r.startsWith('0x') ? r : '0x' + r };
    }) };
  };
  const box = load(['util', 'positions', 'tokens', 'v4'], { fetch, setTimeout: (f, ms) => { if (ms < 20000) f(); } }), { LP } = box;
  V4 = LP.v4;
  check('keccak matches the published value for nothing at all', V4.keccak('') === 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  V4.CHAINS.base.unlisted = false;
  const r = await V4.readChain('base', ME);
  const ids = r.positions.map((p) => p.tokenId).join();
  check('every open position is found among a million, the one sent to it too', ids === '999000,500000,42', ids + ' ' + r.errors.join());
  check('the closed one is not shown, and none is called missing', r.untraced.length === 0 && r.errors.length === 0);
  check('it takes a few hundred questions, not a million', asked < 300, String(asked));
  const p = r.positions[0];
  check('range, fee and pool are read', p.tickLower === -600 && p.tickUpper === 600 && p.feeTier === 0.05 && p.pool === '0x' + V4.keccak(key()) && p.inRange && !p.hook);
  near('fees survive the counter wrapping round', p.fees0, 0.01, 1e-9);
  near('the chain\'s own coin is priced as its wrapped token', p.valueUsd, (p.amount0 + p.amount1) * 2000, 1e-6);

  asked = 0;
  const again = await V4.readChain('base', ME);
  check('a second look asks the old-block nodes nothing', again.positions.length === 3 && asked === 0, String(asked));
  mute = true;
  check('a coin is not worth more than its market can pay', (await V4.readChain('base', ME)).positions.every((x) => x.valueUsd === null));
  mute = false;
  V4.forget(ME);
  check('forgetting an address forgets these as well', box.localStorage.getItem('poollens.v4.v1') === null);

  const csp = src('vercel.json');
  check('the security policy allows every node it asks', Object.values(V4.CHAINS).every((c) => (c.past || []).map((x) => x[0]).concat(c.logs ? c.logs.url : [])
    .every((u) => csp.includes(new URL(u).origin))));
  check('every chain has a viewer and a name', Object.keys(V4.CHAINS).every((c) => LP.positions.STATE_VIEW[c] && LP.positions.RPC[c] && LP.tokens.NATIVE[c]) &&
    Object.keys(V4.CHAINS).length === Object.keys(LP.positions.STATE_VIEW).length);
  V4.CHAINS.base.unlisted = true;
  const u = await V4.readChain('base', ME);
  check('where transfers are not listed, one sent here is counted as untraced and is no failure', u.positions.length === 2 && u.errors.length === 0 &&
    u.untraced[0].missing === 1 && u.untraced[0].total === 4);
  V4.forget(ME);
  down = true;
  const d = await V4.readChain('base', ME);
  check('with no node that remembers, it is a problem and not an empty wallet', d.positions.length === 0 && /could not all be read/.test(d.errors[0]));
}

report();
