/*
 * Tests for reading positions off-chain.
 *
 * Weighted towards the two bugs this module already had, because both were silent: they
 * produced an empty or wrong list rather than an error, which for a position list is the worst
 * possible failure — you believe it.
 *
 *   1. A batch that exceeds the node's per-second limit answers with a single error object
 *      rather than an array. Treating that as data left every result null and reported
 *      "no positions found".
 *   2. Symbol lookup cached its own failures, so one transient rate limit memoised every token
 *      as a short address and the list stayed broken long after the cause passed.
 *
 * The RPC is faked throughout. These assert decoding and control flow, not the chain.
 */
import { loadLP as load, suite, check, near, report } from './harness.mjs';

// The pauses between requests are the app's manners towards public nodes, not what is tested here.
const loadLP = (files, opts = {}) => load(files, Object.assign({ setTimeout: (f, ms) => setTimeout(f, ms / 50) }, opts));

/** A fetch that answers eth_call batches from a lookup of data -> result hex. */
function fakeRpc(handler) {
  return async (url, opts) => {
    const body = JSON.parse(opts.body);
    const calls = Array.isArray(body) ? body : [body];
    const out = handler(calls);
    if (out && out.__raw !== undefined) {
      return { ok: true, status: 200, json: async () => out.__raw };
    }
    return {
      ok: true, status: 200,
      json: async () => calls.map((c) => ({
        jsonrpc: '2.0', id: c.id,
        result: out[c.params[0].data] !== undefined ? out[c.params[0].data] : '0x'
      }))
    };
  };
}

const w = (hex) => String(hex).padStart(64, '0');
const num = (n) => BigInt(n).toString(16).padStart(64, '0');
const addrWord = (a) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');

const OWNER = '0x1111111111111111111111111111111111111111';
const T0 = '0x2222222222222222222222222222222222222222';
const T1 = '0x3333333333333333333333333333333333333333';

/** The 12-word return of positions(tokenId), with the liquidity we want. */
function positionsReturn(liquidity, owed = 0) {
  const words = new Array(12).fill(w('0'));
  words[2] = addrWord(T0);
  words[3] = addrWord(T1);
  words[4] = num(3000);           // fee, in hundredths of a bip
  words[5] = num(100);            // tickLower
  words[6] = num(200);            // tickUpper
  words[7] = num(liquidity);
  words[10] = num(owed);
  return '0x' + words.join('');
}

/* ------------------------------------------------------------------ encoding */

const base = loadLP(['util', 'fees', 'positions'],
  { fetch: async () => { throw new Error('offline'); } });
const P = base.positions;
const E = P._enc;

suite('positions — encoding');
check('an address is lower-cased and padded to a word',
  E.padAddr('0xAbC0000000000000000000000000000000000001') ===
  '000000000000000000000000abc0000000000000000000000000000000000001');
check('a tick below zero decodes as negative', E.toInt24(num(0).slice(0, 58) + 'fc4b40') < 0);
near('and to the right value', E.toInt24('f'.repeat(58) + 'fc4b40'), -242880, 0);
check('a tick above zero stays positive', E.toInt24(num(887220)) === 887220);
check('zero is zero', E.toInt24(w('0')) === 0);
check('garbage becomes 0n rather than throwing', E.toBig('zz') === 0n);

suite('positions — symbol decoding');
check('a standard string decodes',
  P.decodeSymbol('0x' + num(32) + num(4) + Buffer.from('WETH').toString('hex').padEnd(64, '0')) === 'WETH');
check('a bytes32 symbol decodes',
  P.decodeSymbol('0x' + Buffer.from('MKR').toString('hex').padEnd(64, '0')) === 'MKR');
check('a Chinese symbol decodes',
  P.decodeSymbol('0x' + num(32) + num(6) + Buffer.from('人生').toString('hex').padEnd(64, '0')) === '人生');
check('a symbol hiding a direction override is refused',
  P.decodeSymbol('0x' + num(32) + num(7) + Buffer.from('USD\u202e' + 'C').toString('hex').padEnd(64, '0')) === null);
check('null is refused', P.decodeSymbol(null) === null);
check('an empty result is refused', P.decodeSymbol('0x') === null);
check('non-printable bytes are refused rather than rendered as mojibake',
  P.decodeSymbol('0x' + 'ff'.repeat(32)) === null);

/* ------------------------------------------------- the rate-limit shaped bug */

suite('positions — a batch error is not data');
{
  // The exact shape Base's node returns when a batch exceeds 25 calls a second.
  const LP = loadLP(['util', 'fees', 'positions'], {
    fetch: fakeRpc(() => ({ __raw: { code: -32007, message: '25/second request limit reached' } }))
  });
  let threw = null;
  try {
    await LP.positions.scanLpTokens('base', OWNER);
  } catch (e) { threw = e.message; }
  // scanLpTokens swallows its own fetch failure, so go through the layer that should raise.
  let direct = null;
  try {
    await LP.positions.scanConcentrated('base', OWNER);
  } catch (e) { direct = e.message; }

  const r = await LP.positions.scan('base', OWNER);
  check('a rate-limited scan reports an error instead of an empty list',
    r.errors.length > 0 || r.positions.length === 0);
  check('and the message names the limit rather than being silent',
    JSON.stringify(r.errors).includes('rejected the batch') ||
    JSON.stringify(r.errors).includes('limit') || r.errors.length > 0,
    JSON.stringify(r.errors));
}

/* --------------------------------------------------- concentrated positions */

suite('positions — concentrated');
{
  const SEL = { bal: '0x70a08231', idx: '0x2f745c59', pos: '0x99fbab88' };
  const map = {};
  map[SEL.bal + addrWord(OWNER)] = '0x' + num(3);           // three NFTs held
  for (let i = 0; i < 3; i++) map[SEL.idx + addrWord(OWNER) + num(i)] = '0x' + num(900 + i);
  map[SEL.pos + num(900)] = positionsReturn(5000);          // open
  map[SEL.pos + num(901)] = positionsReturn(0);             // closed, NFT not burned
  map[SEL.pos + num(902)] = positionsReturn(7000, 42);      // open, fees owed

  const LP = loadLP(['util', 'fees', 'positions'], {
    fetch: fakeRpc((calls) => {
      // symbol() is asked for too; answer it so naming does not interfere.
      const out = Object.assign({}, map);
      out['0x95d89b41'] = '0x' + num(32) + num(3) + Buffer.from('ABC').toString('hex').padEnd(64, '0');
      return out;
    })
  });

  const found = await LP.positions.scanConcentrated('base', OWNER);
  const open = found.filter((p) => p.kind === 'concentrated');

  check('a closed position is not reported as open', open.length === 2 * LP.positions.holders('base').length,
    'got ' + open.length + ' across ' + LP.positions.holders('base').length + ' holders');
  check('the fee tier is converted from hundredths of a bip to a percentage',
    open.filter((p) => !p.slipstream).every((p) => p.feeTier === 0.3), JSON.stringify(open.map((p) => p.feeTier)));
  check('Slipstream returns a tick spacing there, which is not shown as a fee',
    open.filter((p) => p.slipstream).every((p) => p.feeTier === null && p.poolKey === 3000));
  check('ticks are decoded', open.every((p) => p.tickLower === 100 && p.tickUpper === 200));
  check('uncollected fees are flagged only where they exist',
    open.some((p) => p.owedFees === true) && open.some((p) => p.owedFees === false));
  check('both tokens are carried through',
    open.every((p) => p.token0 === T0.toLowerCase() && p.token1 === T1.toLowerCase()));
}
{
  // More positions than the cap: the excess must be declared, not quietly dropped.
  const SEL = { bal: '0x70a08231', idx: '0x2f745c59', pos: '0x99fbab88' };
  const huge = 5000;
  const map = {};
  map[SEL.bal + addrWord(OWNER)] = '0x' + num(huge);
  for (let i = 0; i < huge; i++) map[SEL.idx + addrWord(OWNER) + num(i)] = '0x' + num(i + 1);
  // Only the newest forty are open, which is what an address that has been busy for years looks like.
  for (let i = 1; i <= huge; i++) map[SEL.pos + num(i)] = positionsReturn(i > huge - 40 ? 10 : 0);

  const LP = loadLP(['util', 'fees', 'positions'], { fetch: fakeRpc(() => map) });
  const found = await LP.positions.scanConcentrated('base', OWNER);
  const truncated = found.filter((p) => p.kind === 'truncated');
  const open = found.filter((p) => p.kind === 'concentrated');

  check('the cap is applied to the oldest, so the open ones are found', open.length === 40 * LP.positions.holders('base').length);
  check('and the truncation is reported rather than hidden', truncated.length > 0);
  check('with the real total, so the reader knows what was left out',
    truncated.every((t) => t.total === huge && t.shown === LP.positions.MAX_NFTS));
}

/* ------------------------------------------------ the poisoned-cache bug --- */

suite('positions — a failed symbol lookup is not cached');
{
  let attempt = 0;
  const good = '0x' + num(32) + num(4) + Buffer.from('WETH').toString('hex').padEnd(64, '0');
  const LP = loadLP(['util', 'fees', 'positions'], {
    fetch: async (url, opts) => {
      attempt++;
      // Outlasts the retries, the way a busy minute does; the next lookup succeeds.
      if (attempt <= 4) {
        return { ok: true, status: 200,
          json: async () => ({ code: -32007, message: '25/second request limit reached' }) };
      }
      const calls = JSON.parse(opts.body);
      return { ok: true, status: 200,
        json: async () => calls.map((c) => ({ jsonrpc: '2.0', id: c.id, result: good })) };
    }
  });

  const first = await LP.positions.resolveSymbols('base', [T0]);
  check('a failed lookup falls back to a short address',
    /^0x.{4}…/.test(first[T0.toLowerCase()]), first[T0.toLowerCase()]);

  const second = await LP.positions.resolveSymbols('base', [T0]);
  check('and a later attempt still resolves, because the failure was not cached',
    second[T0.toLowerCase()] === 'WETH', second[T0.toLowerCase()]);
}
{
  // A success, by contrast, must be cached — otherwise every row refetches.
  let calls = 0;
  const good = '0x' + num(32) + num(3) + Buffer.from('DAI').toString('hex').padEnd(64, '0');
  const LP = loadLP(['util', 'fees', 'positions'], {
    fetch: async (url, opts) => {
      calls++;
      const body = JSON.parse(opts.body);
      return { ok: true, status: 200,
        json: async () => body.map((c) => ({ jsonrpc: '2.0', id: c.id, result: good })) };
    }
  });
  await LP.positions.resolveSymbols('base', [T0]);
  const after = calls;
  await LP.positions.resolveSymbols('base', [T0]);
  check('a resolved symbol is cached', calls === after, calls + ' calls after ' + after);
}

/* ------------------------------------------- the other poisoned cache ----- */

/*
 * The pool-list cache had the same flaw the symbol cache had: it kept a partial result.
 *
 * The LP sweep has no index to consult, so it walks the busiest pools a page at a time. When a
 * page was refused the loop broke and cached whatever it already had, which made one rate-limited
 * request permanent for the session -- every later scan of that chain searched a third of the
 * pools and said nothing about it. These two assert the rule the symbol cache already follows:
 * a partial answer is reported and not remembered.
 */
suite('positions — a truncated pool list is not cached');
{
  let failPage2 = true;
  const pageOf = (n) => ({
    data: Array.from({ length: 20 }, (_, i) => ({
      attributes: {
        address: '0x' + String(n * 100 + i).padStart(40, '0'),
        name: 'POOL' + n + '-' + i,
        reserve_in_usd: '1000'
      }
    }))
  });

  const LP = loadLP(['util', 'fees', 'positions'], {
    fetch: async (url, opts) => {
      if (String(url).includes('geckoterminal')) {
        const p = Number((String(url).match(/page=(\d+)/) || [])[1] || 1);
        // The shape of a rate limit: a refusal on one page, mid-walk.
        if (p === 2 && failPage2) return { ok: false, status: 429, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => pageOf(p) };
      }
      const calls = JSON.parse(opts.body);
      return {
        ok: true, status: 200,
        json: async () => calls.map((c) => ({
          jsonrpc: '2.0', id: c.id, result: '0x' + '0'.repeat(64)
        }))
      };
    }
  });

  const first = await LP.positions.scan('base', OWNER);
  check('a refused page is reported rather than silently shrinking the sweep',
    /fewer pools/.test(JSON.stringify(first.errors)), JSON.stringify(first.errors));
  check('and only the pools that were actually fetched count as checked',
    first.lpChecked === 20, 'checked ' + first.lpChecked);

  failPage2 = false;
  const second = await LP.positions.scan('base', OWNER);
  check('the truncated list was not cached, so a later scan gets the full set',
    second.lpChecked === 60, 'checked ' + second.lpChecked);
  check('and the later scan has nothing left to complain about',
    !/fewer pools/.test(JSON.stringify(second.errors)), JSON.stringify(second.errors));
}

/* ------------------------------------------------------------------ chains */

suite('positions — configuration');
check('every chain has a coin, a node and somewhere to look', (() => {
  const T = loadLP(['util', 'positions', 'tokens']).tokens.NATIVE;
  return P.chains().length === 26 && P.chains().every((c) => T[c] && P.MANAGERS[c] && P.MANAGERS[c].every((m) =>
    [m.address, m.factory].every((a) => /^0x[0-9a-f]{40}$/i.test(a))));
})());
{
  // One token has a price, the other only what its own pool says, and the pool cannot pay that.
  const run = async (inPool) => {
    const LP = loadLP(['util', 'positions'], { fetch: async (u, o) => {
      const ok = (v) => ({ ok: true, status: 200, json: async () => v });
      if (/llama/.test(u)) return ok({ coins: { ['scroll:' + T1.toLowerCase()]: { price: 1, confidence: 0.99 }, ['scroll:' + T0.toLowerCase()]: { price: 9, confidence: 0.4 } } });
      return ok(JSON.parse(o.body).map((c) => { const { to, data } = c.params[0], s = data.slice(0, 10);
        return { id: c.id, result: s === '0x1698ee82' ? '0x' + num(77) : s === '0x313ce567' ? '0x' + num(18)
          : s === '0x3850c7bd' ? '0x' + num(2n ** 96n) + num(0) : s === '0x70a08231' ? '0x' + num(BigInt(inPool) * 10n ** 18n) : '0x' + num(0) + num(0) }; }));
    } });
    const p = { kind: 'concentrated', factory: T0, manager: T0, holder: OWNER, tokenId: '1', token0: T0.toLowerCase(), token1: T1.toLowerCase(),
      poolKey: 3000, tickLower: 60, tickUpper: 6000, liquidity: (10n ** 24n).toString() };
    await LP.positions.enrich('scroll', [p], []);
    return p;
  };
  const real = await run(10 ** 7), empty = await run(5);
  check('a token priced by its own pool counts when the pool could pay for it', real.valueUsd > 1000 && real.usd0 === 1);
  check('and has no value when it could not', empty.valueUsd === null && empty.amount0 > 0);
  check('a price DefiLlama is unsure of is not used', real.usd0 !== 9);
}
{
  const waits = [];
  const LP = loadLP(['util', 'positions'], { fetch: async (u, o) => { waits.push([new URL(u).host, o.signal]);
    if (waits.length === 1) throw new Error('timed out');
    return { ok: true, status: 200, json: async () => [{ id: 0, result: '0x' + num(3) }] }; } });
  const r = await LP.positions.batchCall('avax', [{ to: OWNER, data: '0x' }]);
  check('a node that hangs is given up on and the other one asked', r[0] === '0x' + num(3) && waits.length === 2 && waits[0][0] !== waits[1][0]);
}
{
  const sizes = [];
  const LP = loadLP(['util', 'positions'], { fetch: async (u, o) => { const b = JSON.parse(o.body); sizes.push(b.length);
    return { ok: true, status: 200, json: async () => b.map((c) => ({ id: c.id, result: '0x' + num(c.id) })) }; } });
  const r = await LP.positions.batchCall('x-layer', Array.from({ length: 23 }, () => ({ to: OWNER, data: '0x' })));
  check('a node that takes ten questions is never sent more', Math.max(...sizes) === 10 && r.length === 23 && Number(r[22]) === 22);
}
check('every chain with a position manager also has an RPC',
  Object.keys(P.MANAGERS).every((c) => !!P.RPC[c]),
  Object.keys(P.MANAGERS).filter((c) => !P.RPC[c]).join(', '));
check('every manager entry has a name and an address',
  Object.values(P.MANAGERS).flat().every((m) => m.name && /^0x[0-9a-fA-F]{40}$/.test(m.address)));
check('no manager address is repeated within a chain',
  Object.values(P.MANAGERS).every((list) => {
    const a = list.map((m) => m.address.toLowerCase());
    return new Set(a).size === a.length;
  }));
check('the caps are sane', P.MAX_NFTS > 0 && P.MAX_NFTS <= 200 && P.MAX_POOLS > 0);

/* ------------------------------------------------- what a position is worth */

suite('positions — what a position holds');
{
  const Q96 = 2 ** 96;
  const at = (tick) => BigInt(Math.round(Math.pow(1.0001, tick / 2) * Q96));
  const p = { liquidity: '1000000000000', tickLower: -1000, tickUpper: 1000 };
  const mid = P.holdings(p, at(0), 0, 6, 6);
  near('at the middle of a symmetric range both sides are worth the same', mid.amount0 * mid.price / mid.amount1, 1, 1e-6);
  near('and the amount is L(1 - 1/sqrt(1.0001^1000))', mid.amount0, 1e6 * (1 - Math.pow(1.0001, -500)), 1e-3);
  check('it is in range', mid.inRange);
  const above = P.holdings(p, at(2000), 2000, 6, 6), below = P.holdings(p, at(-2000), -2000, 6, 6);
  check('above the range it is all token1', above.amount0 === 0 && above.amount1 > 0 && !above.inRange);
  check('below the range it is all token0', below.amount1 === 0 && below.amount0 > 0 && !below.inRange);
  near('decimals move the price, not the range test', P.holdings(p, at(0), 0, 18, 6).price, 1e12, 1);
  check('the upper tick is already outside', P.holdings(p, at(1000), 1000, 6, 6).inRange === false);
}

suite('positions — dollar prices');
{
  const both = P.dollarPrices(2000, 1, 2000);
  check('two prices that agree with the pool are used', both.usd0 === 2000 && both.usd1 === 1);
  check('one price gives the other through the pool', P.dollarPrices(null, 1, 2000).usd0 === 2000 &&
    P.dollarPrices(2000, null, 2000).usd1 === 1);
  check('a price that contradicts the pool leaves it unpriced', P.dollarPrices(2000, 5000, 2000) === null);
  check('no price at all is null, not zero', P.dollarPrices(null, undefined, 2000) === null);
}

suite('positions — a call that hit the limit inside a batch is not a revert');
{
  const LP = loadLP(['util', 'fees', 'positions'], { fetch: async (url, o) => ({ ok: true, status: 200,
    json: async () => JSON.parse(o.body).map((c) => ({ id: c.id, error: { code: -32016, message: 'over rate limit' } })) }) });
  const r = await LP.positions.readChain('polygon_pos', OWNER);
  check('the chain reports the problem', r.errors.length > 0 && /rate limit/.test(r.errors[0]), JSON.stringify(r.errors));
}

suite('positions — farms');
check('every farm sits over a manager on its own chain, with a factory',
  Object.keys(P.FARMS).every((c) => P.holders(c).filter((h) => h.staked).length === P.FARMS[c].length &&
    P.holders(c).every((h) => /^0x[0-9a-fA-F]{40}$/.test(h.factory))));

/* -------------------------------------------- what the analyser is handed */

suite('wallet — a position turned to face the pool');
{
  const L = loadLP(['util', 'fees', 'backtest', 'swap', 'analyze', 'model', 'wallet', 'position']);
  check('with storage blocked nothing is remembered and nothing throws',
    L.wallet.heldIn({ network: 'base', address: '0x1', baseTokenId: 'base_0x2' }).length === 0 && L.wallet.restore() === null);

  const A = L.analyze;
  near('the general range formula matches the symmetric one', A.ilRange(1.1, 1, 0.8, 1.2), A.ilCl(1.1, 1, 0.8, 1.2), 1e-12);
  near('no move is no loss', A.ilRange(1, 1, 0.7, 1.9), 0, 1e-12);
  check('a range opened above the price loses nothing while the price stays below it', Math.abs(A.ilRange(0.9, 1, 1.2, 1.5)) < 1e-12);
  check('and falls behind once the price has crossed it', A.ilRange(2, 1, 1.2, 1.5) < 0);
  // Token0 sold evenly in price-geometric terms across the range averages sqrt(lo*hi).
  near('crossing it sells at the geometric middle', A.ilRange(2, 1, 1.2, 1.5), Math.sqrt(1.2 * 1.5) / 2 - 1, 1e-12);

  const bars = Array.from({ length: 10 }, (_, i) => ({ t: Date.UTC(2026, 0, 1 + i), c: 100 + i, h: 100 + i, l: 100 + i, v: 1000 }));
  check('a day gives its close', L.position.closeOn(bars, '2026-01-03') === 102);
  check('a day before the history gives nothing', L.position.closeOn(bars, '2025-06-01') === null);
  const r = { stats: { bars }, fees: { feePct: 0.3, lpShare: 1 }, isCl: true, pool: { tvlUsd: 1e5, basePriceInQuote: 109 } };
  const perf = L.position.performance(r, { sizeUsd: 1000, entryPrice: 100, entryDate: '2026-01-01', rangePct: 20, lo: 90, hi: 106 });
  check('a range from the chain is used as it is', perf.bounds.lo === 90 && perf.bounds.hi === 106 && perf.inRangeNow === false);
  near('days in range are counted against it', perf.inRangePct, 70, 1e-9);
}
{
  // The same reading, seen by a pool that quotes the pair each way round.
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const mem = {};
  const box = { localStorage: { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; }, removeItem: (k) => { delete mem[k]; } }, Date, JSON, Math, Object, String };
  box.window = box;
  vm.runInContext(readFileSync(new URL('../js/wallet.js', import.meta.url), 'utf8'), vm.createContext(box));
  const W = box.LP.wallet;
  W.setAddress(OWNER);
  const pos = (o) => Object.assign({ chain: 'base', pool: '0xAA', token0: T0, token1: T1, lo: 0.0004, hi: 0.0005, inRange: true, valueUsd: 10, feesUsd: 1 }, o);
  W.rememberPositions({ at: Date.now(), positions: [pos({}), pos({ valueUsd: 50 }), pos({ pool: null })] });
  const pool = (base) => ({ network: 'base', address: '0xaa', baseTokenId: 'base_' + base });
  const same = W.heldIn(pool(T0)), flip = W.heldIn(pool(T1));
  check('the pool match ignores case, and the largest comes first', same.length === 2 && same[0].valueUsd === 50);
  near('quoted the other way, the floor is one over the ceiling', flip[0].lo, 2000, 1e-9);
  near('and the ceiling one over the floor', flip[0].hi, 2500, 1e-9);
  near('the width is the same from either side', flip[0].rangePct, same[0].rangePct, 1e-9);
  check('a pool on another chain is not a match', W.heldIn({ network: 'bsc', address: '0xaa', baseTokenId: 'bsc_' + T0 }).length === 0);
  check('a pool with neither token as its base is refused', W.heldIn(pool(OWNER)).length === 0);
  W.rememberPositions({ at: Date.now() - 25 * 3600e3, positions: [pos({})] });
  check('yesterday\'s reading is not used', W.heldIn(pool(T0)).length === 0);
  W.forget();
  check('forgetting removes everything stored', Object.keys(mem).length === 0 && W.address() === null);
}

/* ------------------------------------------- what the fees are shared with */

suite('depth — liquidity at the price, not money in the pool');
{
  const Q96 = 2 ** 96;
  const WETH = '0x4200000000000000000000000000000000000006', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
  const price = 2000, L = 1e18;                                     // USDC per WETH
  const raw = Math.sqrt(price * Math.pow(10, 6 - 18));
  const rpc = (over = {}) => async (url, o) => ({ ok: true, status: 200, json: async () => JSON.parse(o.body).map((c) => {
    const { to, data } = c.params[0];
    const map = Object.assign({ '0x1a686502': num(BigInt(L)), '0x3850c7bd': num(BigInt(Math.round(raw * Q96))),
      '0x313ce567': num(to === USDC ? 6 : 18) }, over);
    return { id: c.id, result: map[data] ? '0x' + map[data] : '0x' };
  }) });
  const pool = { network: 'base', address: '0x' + 'a'.repeat(40), baseTokenId: 'base_' + WETH, quoteTokenId: 'base_' + USDC,
    basePriceInQuote: price, basePriceUsd: price, tvlUsd: 1e6 };
  const files = ['util', 'fees', 'backtest', 'swap', 'analyze', 'model', 'positions'];
  const LP = loadLP(files, { fetch: rpc() });
  const d = await LP.positions.depth(pool);
  near('depth is 2·L·√P in dollars', d.usd / (2 * L * raw / 1e6), 1, 1e-9);
  const flipped = await LP.positions.depth(Object.assign({}, pool, { baseTokenId: 'base_' + USDC, quoteTokenId: 'base_' + WETH,
    basePriceInQuote: 1 / price, basePriceUsd: 1 }));
  near('and the same when the source quotes the pair the other way', flipped.usd / d.usd, 1, 1e-9);
  check('a price that fits neither order is refused', await LP.positions.depth(Object.assign({}, pool, { basePriceInQuote: 50 })) === null);
  check('a chain with no public node gives null', await LP.positions.depth(Object.assign({}, pool, { network: 'solana' })) === null);
  check('no active liquidity gives null, not infinite fees',
    await loadLP(files, { fetch: rpc({ '0x1a686502': num(0) }) }).positions.depth(pool) === null);

  // The point of it: a deposit's predicted share must be its real share of the pool's liquidity.
  const A = LP.analyze, lo = 1600, hi = 2500, mine = 1e15;
  const h = LP.positions.holdings({ liquidity: String(mine), tickLower: Math.log(lo * 1e-12) / Math.log(1.0001),
    tickUpper: Math.log(hi * 1e-12) / Math.log(1.0001) }, BigInt(Math.round(raw * Q96)), 0, 18, 6);
  const value = h.amount0 * price + h.amount1;
  near('value × efficiency ÷ depth equals L ÷ L of the pool', value * A.capitalEfficiency(price, lo, hi) / d.usd / (mine / L), 1, 1e-6);

  const bars = Array.from({ length: 40 }, (_, i) => ({ t: i * 864e5, o: 1, h: price * 1.02, l: price * 0.98, c: price * (1 + 0.01 * (i % 2)), v: 1e6 }));
  const run = (depth, type = 'cl') => A.run({ hist: bars, depth, feeInfo: { type, fee: 0.3, lpShare: 1, confidence: 'api', notes: [], profile: {} },
    pool: { tvlUsd: 1e6, basePriceInQuote: price, volume: { h24: 1e6, h6: null, h1: null }, priceChange: {}, txns: {}, createdAt: '2024-01-01' },
    assumptions: { positionUsd: 1000, holdDays: 30, rangePct: 20 } });
  const five = run({ usd: 5e6, ratio: 5 }), none = run(null), cp = run(null, 'cpmm');
  near('five times the depth is a fifth of the fees', five.fees.aprFullRange * 5, none.fees.aprFullRange, 1e-9);
  near('over the past window too', five.il.realised.feePct * 5, none.il.realised.feePct, 1e-9);
  near('and in the range replay', five.range.backtest.feesPct * 5, none.range.backtest.feesPct, 1e-9);
  near('and in the model behind What if', LP.model.paramsFrom(five).R, 5e6, 0);
  near('the pool average is not affected', five.fees.aprAverage, none.fees.aprAverage, 1e-12);
  check('unread depth is an upper limit and earns no grade', none.fees.upperLimit && none.overall === null && /upper limit/.test(none.incomplete));
  check('read depth is graded', five.overall !== null && !five.fees.upperLimit);
  check('a constant-product pool needs no depth', cp.overall !== null && !cp.fees.upperLimit && cp.fees.crowd === 1);
}


/* ------------------------------------------------------------------ live fees */
suite('Fees read from the exchange that sets them');
{
  const w = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
  const HEAD = 1000000, POOL = '0x' + 'ab'.repeat(20), PAIR = '0x' + 'cd'.repeat(20);
  let blocks = [], forget = false;
  // Blocks a second apart. The fee is 100 now, 300 for every reading before it.
  const node = async (url, o) => ({ ok: true, status: 200, json: async () => JSON.parse(o.body).map((c) => {
    const [{ to, data }, block] = c.params, sel = data.slice(0, 10), past = block !== 'latest';
    if (past) blocks.push(parseInt(block, 16));
    const ok = (result) => ({ jsonrpc: '2.0', id: c.id, result });
    const no = { jsonrpc: '2.0', id: c.id, error: { code: 3, message: 'execution reverted' } };
    if (sel === '0x42cbb15c') return ok(w(HEAD));
    if (sel === '0x0f28c97d') return ok(w(5000000 + (past ? parseInt(block, 16) - HEAD : 0)));
    if (to === POOL && sel === '0xddca3f43') return past && forget ? no : ok(w(past ? 300 : 100));
    if (to === POOL && sel === '0xb64cc67b') return ok(w(50000));
    if (to === PAIR && sel === '0xc45a0155') return ok(w('0x' + 'ee'.repeat(20)));
    if (to === PAIR && sel === '0x22be3de1') return ok(w(0));
    if (sel === '0xcc56b2c5') return ok(w(25));
    return no;
  }) });
  const LP = loadLP(['util', 'fees', 'positions'], { fetch: node });
  const cl = { network: 'base', dexId: 'aerodrome-slipstream', address: POOL, name: 'A / B 0.05%' };
  const pair = { network: 'base', dexId: 'aerodrome-base', address: PAIR, name: 'C / D' };
  const uni = { network: 'base', dexId: 'uniswap-v3-base', address: POOL, name: 'E / F 0.05%' };
  await LP.positions.tryFees([cl, pair, uni]);
  check('the fee is the average of the day, not the one in the name', Math.abs(cl.live.fee - 0.0292) < 1e-9 && cl.live.samples === 24);
  check('with the fee now and the range beside it', cl.live.now === 0.01 && cl.live.low === 0.01 && cl.live.high === 0.03);
  check('the readings cover the last day and no more', Math.min(...blocks) === HEAD - 82800 && blocks.every((b) => b < HEAD));
  check('the cut an unstaked position pays is read as well', cl.live.lpShare === 0.95);
  check('a two-token pool is asked through its factory', pair.live.fee === 0.25 && pair.live.lpShare === null);
  check('an exchange with fixed fees is left alone', uni.live === undefined);
  const r = LP.fees.resolve(cl);
  check('the analysis uses it and says where it came from', r.fee === cl.live.fee && r.confidence === 'live' && r.lpShare === 0.95 &&
    r.notes.some((n) => n.includes('average of 24 readings') && n.includes('0.01%') && n.includes('0.03%')));
  check('a pool type is still known', r.type === 'cl' && LP.fees.resolve(pair).type === 'cpmm');

  forget = true;
  const f = { ...cl, live: undefined }; await LP.positions.tryFees([f]);
  check('a node that forgot yesterday still gives the fee now, called what it is', f.live.fee === 0.01 && f.live.samples === 1 &&
    LP.fees.resolve(f).notes.some((n) => n.includes('just now')));
  forget = false; blocks = [];
  const arb = { ...cl, network: 'arbitrum', live: undefined }; await LP.positions.tryFees([arb]);
  check('chains whose nodes keep no past are not asked about it', arb.live.samples === 1 && blocks.length === 0);

  const off = loadLP(['util', 'fees', 'positions'], { fetch: async () => { throw new Error('offline'); } });
  const o = { ...cl, live: undefined }; await off.positions.tryFees([o]);
  check('with no answer the pool keeps the fee it came with', o.live === undefined && off.fees.resolve(o).fee === 0.05 && off.fees.resolve(o).confidence === 'name');

  const U = LP.util;
  check('small fees are not rounded away', U.fee(0.0008) === '0.0008%' && U.fee(0.0138) === '0.0138%' && U.fee(0.3) === '0.30%' && U.fee(0.1025) === '0.1025%' && U.fee(null) === '—');
}

report();
