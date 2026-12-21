/*
 * Pair volatility.
 *
 * The checks that matter here are synthetic, because a test that reads the shipped data file
 * and asserts "WETH is about 63%" only proves the file was downloaded. These build series whose
 * answer is known from arithmetic that is not the arithmetic under test, and the correlation
 * cases are the point: the whole justification for shipping returns instead of a volatility per
 * token is that subtracting two series handles correlation for free, so that property is what
 * gets pinned.
 */
import { readFileSync } from 'node:fs';
import { loadLP } from './harness.mjs';

let pass = 0, fail = 0;
const check = (what, cond, detail) => {
  if (cond) { pass++; } else { fail++; console.log('  FAILED: ' + what + (detail ? ' -- ' + detail : '')); }
};
const near = (what, got, want, tol) =>
  check(what, got !== null && Math.abs(got - want) <= tol,
        'got ' + (got === null ? 'null' : got.toFixed(6)) + ', wanted ' + want);
const suite = (n) => console.log('\n' + n);

const LP = loadLP(['util', 'lvr', 'vol'], { fetch: async () => { throw new Error('offline'); } });
const V = LP.vol;

const SCALE = 10000;
/* Build a table by hand. Returns are given as plain numbers and scaled here, so the fixtures
 * read as the returns they are rather than as basis points. */
function table(tokens, days) {
  const out = {};
  for (const [k, spec] of Object.entries(tokens)) {
    out[k] = { s: spec.s, e: spec.e === undefined ? 20800 : spec.e,
               r: spec.r.map((x) => Math.round(x * SCALE)) };
  }
  return { asOf: '2026-01-01', days: days || 90, scale: SCALE, tokens: out,
           coverage: { pools: 1, ofPools: 2, tvlPct: 50 } };
}
const alt = (a, n) => Array.from({ length: n }, (_, i) => (i % 2 ? -a : a));
const zeros = (n) => Array.from({ length: n }, () => 0);

/* The sample standard deviation of an alternating +a/-a series of even length n is exactly
 * a*sqrt(n/(n-1)). Derived here, not taken from the module. */
const altSd = (a, n) => a * Math.sqrt(n / (n - 1));
const ann = (daily) => daily * Math.sqrt(365);

suite('vol -- a known series gives the known volatility');
{
  const n = 90, a = 0.02;
  V.load(table({
    'ethereum:0xaaa': { s: 'MOVER', r: alt(a, n) },
    'ethereum:0xbbb': { s: 'STABLE', r: zeros(n) }
  }));
  check('the table loads', V.ready());
  check('it reports its window', V.windowDays() === 90);
  check('it counts its tokens', V.tokenCount() === 2);

  const v = V.pairVol('Ethereum', '0xAAA', '0xBBB');
  near('a mover against a flat token gives the mover\'s own volatility',
    v.sigma, ann(altSd(a, n)), 1e-6);
  check('it reports how many days it used', v.days === n);
  check('it names the tokens', v.symbols.join('/') === 'MOVER/STABLE');

  check('the chain name is matched case- and space-insensitively',
    V.has('ETHEREUM', '0xAAA') && V.has('ethereum', '0xaaa'));
}

suite('vol -- correlation is handled, which is the whole point');
{
  const n = 90, a = 0.02;
  V.load(table({
    'ethereum:0x1': { s: 'A', r: alt(a, n) },
    'ethereum:0x2': { s: 'SAME', r: alt(a, n) },            // perfectly correlated
    'ethereum:0x3': { s: 'OPP', r: alt(-a, n) },            // perfectly anti-correlated
    'ethereum:0x4': { s: 'HALF', r: alt(a / 2, n) },        // correlated, smaller
    'ethereum:0x5': { s: 'FLAT', r: zeros(n) }
  }));

  near('two tokens that move identically have ZERO volatility against each other',
    V.pairVol('ethereum', '0x1', '0x2').sigma, 0, 1e-9);

  near('two tokens that move oppositely have DOUBLE the volatility',
    V.pairVol('ethereum', '0x1', '0x3').sigma, ann(altSd(2 * a, n)), 1e-6);

  near('a correlated pair of different sizes leaves only the difference',
    V.pairVol('ethereum', '0x1', '0x4').sigma, ann(altSd(a / 2, n)), 1e-6);

  const solo = V.pairVol('ethereum', '0x1', '0x5').sigma;
  const corr = V.pairVol('ethereum', '0x1', '0x2').sigma;
  check('a correlated pair is strictly calmer than the same token against a flat one',
    corr < solo);

  /*
   * This is the error a per-token volatility table would make. Combining two scalars without a
   * correlation gives sqrt(sA^2 + sB^2); for two identical tokens that is sqrt(2)*s, when the
   * truth is zero. The gap is the reason this module ships returns.
   */
  const naive = Math.sqrt(solo * solo + solo * solo);
  check('the naive scalar combination would have been badly wrong here',
    naive > 1.4 * solo && corr < 1e-9, 'naive ' + naive.toFixed(4) + ' vs true 0');
}

suite('vol -- it refuses rather than guesses');
{
  const n = 90;
  V.load(table({
    'ethereum:0x1': { s: 'A', r: alt(0.02, n) },
    'ethereum:0x2': { s: 'SHORT', r: alt(0.02, 10) },
    'ethereum:0x3': { s: 'STALE', r: alt(0.02, n), e: 20700 }
  }));
  check('an unknown token gives an error, not a number',
    !!V.pairVol('ethereum', '0x1', '0xZZZ').error);
  check('two unknown tokens say so',
    (V.pairVol('ethereum', '0xYY', '0xZZ').error || '').includes('either'));
  check('too little overlapping history is refused',
    !!V.pairVol('ethereum', '0x1', '0x2').error);
  check('the refusal says how many days it had',
    (V.pairVol('ethereum', '0x1', '0x2').error || '').includes('10'));
  check('a feed that ends on a different day is refused',
    (V.pairVol('ethereum', '0x1', '0x3').error || '').includes('same day'));

  V.load({ tokens: {}, scale: SCALE, days: 90 });
  check('an empty table still answers safely', !!V.pairVol('ethereum', '0x1', '0x2').error);
  check('a malformed document is rejected by load', V.load({ nope: true }) === false);
}

suite('vol -- what it does to a pool');
{
  const n = 90, a = 0.03;
  V.load(table({
    'base:0xweth': { s: 'WETH', r: alt(a, n) },
    'base:0xusdc': { s: 'USDC', r: zeros(n) }
  }));
  const sigma = ann(altSd(a, n));
  const bleed = (sigma * sigma / 8) * 100;

  const pool = { chain: 'Base', underlyingTokens: ['0xWETH', '0xUSDC'],
                 apyBase: bleed * 1.5, apyReward: 999, apy: bleed * 1.5 + 999 };
  const r = V.assess(pool);
  near('the bleed matches sigma squared over eight', r.lvrApr, bleed, 1e-6);
  near('net is fee income minus the bleed', r.netApr, bleed * 0.5, 1e-6);
  near('the ratio is fee over bleed', r.ratio, 1.5, 1e-9);
  check('a pool earning half again its bleed reads good', r.verdict === 'good');

  /*
   * The emissions trap. apyReward here is 999%, so anything reading `apy` would call this pool
   * magnificent. Emissions are not compensation for arbitrage -- they are a separate payment
   * that stops -- so netting them against a structural cost would make every incentive farm
   * look structurally sound, which is the exact error the panel exists to prevent.
   */
  check('emissions are excluded: a huge apyReward does not move the answer',
    Math.abs(r.feeApr - bleed * 1.5) < 1e-9);

  const thin = V.assess({ chain: 'Base', underlyingTokens: ['0xWETH', '0xUSDC'],
                          apyBase: bleed * 0.5 });
  check('a pool earning half its bleed reads bad', thin.verdict === 'bad');
  check('net goes negative there', thin.netApr < 0);

  const edge = V.assess({ chain: 'Base', underlyingTokens: ['0xWETH', '0xUSDC'],
                          apyBase: bleed * 1.05 });
  check('barely clearing the bleed is a warning, not a pass', edge.verdict === 'warn');

  check('a pool with one token is not assessed',
    V.assess({ chain: 'Base', underlyingTokens: ['0xWETH'], apyBase: 5 }) === null);
  check('a pool whose pair cannot be priced returns null, not zero',
    V.assess({ chain: 'Base', underlyingTokens: ['0xWETH', '0xNOPE'], apyBase: 5 }) === null);
  check('a stable pair with no movement cannot divide by zero',
    V.assess({ chain: 'Base', underlyingTokens: ['0xUSDC', '0xUSDC'], apyBase: 5 }).ratio === null);
}

suite('vol -- one implementation of sigma squared over eight');
{
  const n = 90;
  V.load(table({ 'e:0x1': { s: 'A', r: alt(0.04, n) }, 'e:0x2': { s: 'B', r: zeros(n) } }));
  const r = V.assess({ chain: 'e', underlyingTokens: ['0x1', '0x2'], apyBase: 10 });
  near('the bleed agrees with LP.lvr to the last decimal',
    r.lvrApr, LP.lvr.lvrApr(r.sigma), 1e-12);
  near('and with the breakeven inverse', LP.lvr.breakevenVol(r.lvrApr), r.sigma, 1e-9);
}

suite('vol -- the shipped data file');
{
  const doc = JSON.parse(readFileSync(new URL('../data/token-vol.json', import.meta.url), 'utf8'));
  check('it loads', V.load(doc));
  check('it has a window and a date', V.windowDays() >= 30 && /^\d{4}-\d\d-\d\d$/.test(V.asOf()));
  check('it carries a few hundred tokens', V.tokenCount() >= 200, 'got ' + V.tokenCount());
  check('it reports its own pool coverage', V.coverage() && V.coverage().tvlPct > 0);

  const ends = Object.values(doc.tokens).map((t) => t.e);
  check('every series records its last day', ends.every((e) => Number.isInteger(e) && e > 0));
  check('they all end within two days of each other',
    Math.max(...ends) - Math.min(...ends) <= 2);
  check('returns are stored as integers', Object.values(doc.tokens)
    .every((t) => t.r.every((x) => Number.isInteger(x))));

  const W = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
  const U = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
  const T = '0xdac17f958d2ee523a2206206994597c13d831ec7';
  const B = '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599';
  const wu = V.pairVol('Ethereum', W, U);
  const wb = V.pairVol('Ethereum', W, B);
  const ut = V.pairVol('Ethereum', U, T);

  check('ETH against a dollar stablecoin lands in a believable range',
    wu.sigma > 0.25 && wu.sigma < 1.2, wu.sigma && wu.sigma.toFixed(3));
  check('two dollar stablecoins are near zero', ut.sigma < 0.06, ut.sigma && ut.sigma.toFixed(4));
  check('ETH against BTC is calmer than ETH against a stablecoin, because they move together',
    wb.sigma < wu.sigma * 0.8, (wb.sigma / wu.sigma).toFixed(2) + ' of it');

  /*
   * Quantising returns to a basis point adds uniform noise with standard deviation
   * 1/(scale*sqrt(12)) ~ 2.9e-5, against a daily return of order 3e-2 for ETH. Variances add,
   * so the inflation is (2.9e-5/3e-2)^2 ~ 1e-6 -- far below the sampling error on sigma itself.
   * Worth pinning so a future change to scale cannot quietly start mattering.
   */
  const qNoise = 1 / (doc.scale * Math.sqrt(12));
  const dailyEth = wu.sigma / Math.sqrt(365);
  check('quantisation noise is negligible against the signal it rides on',
    (qNoise / dailyEth) < 0.01, (100 * qNoise / dailyEth).toFixed(3) + '%');
}

suite('vol -- it fits the screener\'s own row shape');
{
  const n = 90;
  V.load(table({ 'base:0xa': { s: 'A', r: alt(0.03, n) }, 'base:0xb': { s: 'B', r: zeros(n) } }));

  /* LP.llama normalises underlyingTokens to `underlying`, lowercased. A pool arriving in that
   * shape must assess identically, or the screener silently prices nothing. */
  const raw = V.assess({ chain: 'Base', underlyingTokens: ['0xA', '0xB'], apyBase: 7 });
  const normalised = V.assess({ chain: 'Base', underlying: ['0xa', '0xb'], apyBase: 7 });
  check('a normalised screener row assesses at all', normalised !== null);
  check('and gives the same answer as the raw row',
    normalised && Math.abs(normalised.sigma - raw.sigma) < 1e-12 &&
    normalised.verdict === raw.verdict);

  /*
   * Count computations, not cache entries. The entry is written on a miss AND present on a hit,
   * so cache size is identical whether the cache is consulted or ignored -- an earlier version
   * of this check compared sizes and therefore passed with the cache switched off.
   */
  const c0 = V.computeCount();
  for (let i = 0; i < 50; i++) V.assess({ chain: 'Base', underlying: ['0xa', '0xb'], apyBase: 7 });
  check('fifty pools on the same pair cost no further computation',
    V.computeCount() === c0, 'computed ' + (V.computeCount() - c0) + ' extra times');

  const c1 = V.computeCount();
  V.assess({ chain: 'Base', underlying: ['0xb', '0xa'], apyBase: 7 });
  check('the reversed pair is its own entry, because A/B is not B/A',
    V.computeCount() === c1 + 1);

  V.load(table({ 'base:0xa': { s: 'A', r: alt(0.09, n) }, 'base:0xb': { s: 'B', r: zeros(n) } }));
  const after = V.assess({ chain: 'Base', underlying: ['0xa', '0xb'], apyBase: 7 });
  check('reloading the table does not serve the old cached volatility',
    after.sigma > raw.sigma * 2, 'was ' + raw.sigma.toFixed(3) + ', now ' + after.sigma.toFixed(3));
}

suite('vol -- a bleed too small to measure gets no ratio');
{
  const n = 90;
  /* A near-rigid peg: daily moves of 1bp, annualising to well under MIN_SIGMA. */
  V.load(table({
    'e:0xs1': { s: 'USDC', r: alt(0.0001, n) },
    'e:0xs2': { s: 'USDT', r: zeros(n) },
    'e:0xw':  { s: 'WETH', r: alt(0.03, n) }
  }));

  const peg = V.assess({ chain: 'e', underlying: ['0xs1', '0xs2'], apyBase: 5 });
  check('the pegged pair is still priced', peg !== null);
  check('its volatility is below the measurable floor', peg.sigma < V.MIN_SIGMA);
  check('it is flagged negligible', peg.negligible === true);
  check('and NO ratio is reported, because dividing by it is division by noise',
    peg.ratio === null);
  check('net is still reported, since that does not blow up', peg.netApr > 4.9);

  const vol = V.assess({ chain: 'e', underlying: ['0xw', '0xs2'], apyBase: 5 });
  check('a genuinely volatile pair is not flagged negligible', vol.negligible === false);
  check('and does get a ratio', vol.ratio !== null);

  /*
   * The bug this guards. Before the floor, fee/bleed on the pegged pair came out in the tens
   * of thousands, and sorting the screener by that ratio turned it into a list of stablecoins
   * ranked by rounding error.
   */
  const naive = peg.feeApr / peg.lvrApr;
  check('without the floor the ratio would have been absurd', naive > 1000,
    'naive ratio ' + naive.toFixed(0));
}

suite('vol -- ranking by surviving yield re-orders against raw APR');
{
  const n = 90;
  /*
   * The first numbers tried here did NOT reverse: a pool paying 40% against a 17% bleed still
   * keeps 23 points and deservedly outranks a calm pool paying 6. That was the test being
   * wrong rather than the code, and it is worth saying so -- a high advertised APR is not by
   * itself the error this column catches. The error is an APR that does not cover its own
   * bleed, so the pair below is chosen to actually be that.
   */
  V.load(table({
    'e:0xloud': { s: 'LOUD', r: alt(0.08, n) },
    'e:0xcalm': { s: 'CALM', r: alt(0.01, n) },
    'e:0xusd':  { s: 'USD',  r: zeros(n) }
  }));
  const loud = V.assess({ chain: 'e', underlying: ['0xloud', '0xusd'], apyBase: 25 });
  const calm = V.assess({ chain: 'e', underlying: ['0xcalm', '0xusd'], apyBase: 6 });

  check('the loud pool advertises far more', loud.feeApr > calm.feeApr * 3);
  check('and it does not cover its own bleed', loud.netApr < 0);
  check('but bleeds far more too', loud.lvrApr > calm.lvrApr * 20);
  check('so the calm pool keeps more of its yield', calm.netApr > loud.netApr,
    'calm ' + calm.netApr.toFixed(2) + ' vs loud ' + loud.netApr.toFixed(2));
  check('which is a different order from sorting by APR, the whole point of the column',
    loud.feeApr > calm.feeApr && calm.netApr > loud.netApr);
}

suite('vol -- the table knows how old it is');
{
  const n = 90;
  const day = 86400000;
  const base = table({ 'e:0xa': { s: 'A', r: alt(0.03, n) }, 'e:0xb': { s: 'B', r: zeros(n) } });

  base.asOf = '2026-06-01';
  V.load(base);
  const t0 = Date.parse('2026-06-01T00:00:00Z');
  check('a table built today is not stale', V.isStale(t0) === false);
  check('age is zero on the day', V.ageDays(t0) === 0);
  check('age counts whole days', V.ageDays(t0 + 5 * day) === 5);
  check('still fresh inside the threshold', V.isStale(t0 + (V.STALE_DAYS - 1) * day) === false);
  check('stale past it', V.isStale(t0 + (V.STALE_DAYS + 1) * day) === true);

  /*
   * A trailing window does not stay right by being left alone. Three missed weekly refreshes
   * is enough that the numbers describe a different market, so the page says so.
   */
  check('three missed weekly refreshes reads stale', V.isStale(t0 + 22 * day) === true);

  const noDate = table({ 'e:0xa': { s: 'A', r: alt(0.03, n) } });
  delete noDate.asOf;
  V.load(noDate);
  check('a table with no date reports no age', V.ageDays() === null);
  check('and is treated as stale, not as fresh',
    V.isStale() === true);

  const bad = table({ 'e:0xa': { s: 'A', r: alt(0.03, n) } });
  bad.asOf = 'not-a-date';
  V.load(bad);
  check('an unparseable date does not throw or come out negative', V.ageDays() === null);
}

console.log('\nall ' + pass + ' checks passed');
if (fail) { console.log(fail + ' FAILED'); process.exit(1); }
