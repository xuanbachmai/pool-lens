/*
 * The scheduled alert check.
 *
 * Until this file existed the alert runner had no tests at all, which is a strange gap for the
 * one part of the project that speaks to the user when nobody is watching. A screener that
 * renders a wrong number gets looked at; an alert that fires wrongly at 4am, or stays silent
 * when it should not, is trusted precisely because it is unattended.
 *
 * Everything here runs against fixtures. The evaluators take state as an argument and return
 * what fired, so none of them needs the network -- which is the property that made them testable
 * and is worth keeping.
 */
import { suite, check, near, report } from './harness.mjs';
import { loadBrowserModules } from '../tools/browser-modules.mjs';
import {
  evaluateBleed, evaluate, evaluateCampaigns, evaluatePendle, dayBucket, stripNetwork
} from '../alerts/check.mjs';

/* ----------------------------------------------------------------- fixtures */

const SCALE = 10000;
const DAY = 86400000;

/** An ISO date `n` days before now, so a fixture can be built fresh or deliberately stale. */
const asOfDaysAgo = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);

/**
 * A volatility table built by hand. Returns are given as plain numbers and scaled here, so the
 * fixtures read as the returns they are.
 */
function table(tokens, { ageDays = 0, days = 90 } = {}) {
  const out = {};
  for (const [k, spec] of Object.entries(tokens)) {
    out[k] = { s: spec.s, e: spec.e === undefined ? 20800 : spec.e,
               r: spec.r.map((x) => Math.round(x * SCALE)) };
  }
  return { asOf: asOfDaysAgo(ageDays), days, scale: SCALE, tokens: out,
           coverage: { pools: 1, ofPools: 2, tvlPct: 50 } };
}

const alt = (a, n) => Array.from({ length: n }, (_, i) => (i % 2 ? -a : a));
const zeros = (n) => Array.from({ length: n }, () => 0);

// The sample standard deviation of an alternating +a/-a series of even length n is exactly
// a*sqrt(n/(n-1)). Derived here rather than taken from the module under test.
const altSd = (a, n) => a * Math.sqrt(n / (n - 1));
const annual = (daily) => daily * Math.sqrt(365);

const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';

/** A pool as fetchPool() returns it. Volume is what moves the fee APR. */
function pool(over = {}) {
  return {
    name: 'WETH / USDC',
    price: 2400,
    tvl: 50_000_000,
    depthUsd: 50_000_000,
    volume24h: 15_000_000,
    feePct: 0.05,
    dexId: 'uniswap_v3',
    tokens: [WETH, USDC],
    ...over
  };
}

const position = (over = {}) => ({
  label: 'WETH/USDC 0.05%', network: 'eth', address: '0xpool', ...over });

/**
 * A fresh LP with its own vol table. Each case gets one so a table loaded by an earlier check
 * cannot leak into a later one -- LP.vol holds its data in a module-level closure.
 */
function context(tokens, opts) {
  const LP = loadBrowserModules(undefined, { fetch: async () => { throw new Error('offline'); } });
  const ok = LP.vol.load(table(tokens, opts));
  if (!ok) throw new Error('fixture table was rejected by LP.vol.load');
  return { LP, vol: LP.vol };
}

/** The ordinary case: one volatile asset against a flat one, 90 days. */
const loud = (a) => ({
  [`ethereum:${WETH}`]: { s: 'WETH', r: alt(a, 90) },
  [`ethereum:${USDC}`]: { s: 'USDC', r: zeros(90) }
});

/* --------------------------------------------------------------- the basics */

suite('alerts — token ids are stripped of their network prefix');

check('a plain network id comes off', stripNetwork(`eth_${WETH}`) === WETH);
check('a network id containing an underscore comes off too',
  stripNetwork(`polygon_pos_${WETH}`) === WETH,
  'split on the last underscore, not the first');
check('a hyphenated network id is handled', stripNetwork(`sui-network_0xabc`) === '0xabc');
check('a Solana mint survives', stripNetwork('solana_So11111111111111111111111111111111111111112')
  === 'So11111111111111111111111111111111111111112');
check('an id with no prefix is returned as-is', stripNetwork('0xabc') === '0xabc');
check('a missing id is null', stripNetwork(null) === null);

suite('alerts — countdowns fire once per threshold');

check('far out is silent', dayBucket(40) === null);
check('30 days reports', dayBucket(30) === 30);
check('29 days is still the 30 bucket', dayBucket(29) === 30);
check('14 days moves to its own bucket', dayBucket(14) === 14);
check('a fraction of a day stays in the 1 bucket rather than rounding to zero',
  dayBucket(0.2) === 1);
check('something already past is silent', dayBucket(-1) === null);
check('14.4 days buckets on the figure the message shows, not the raw one',
  dayBucket(14.4) === 14, 'otherwise 14.4 and 13.9 both say "14 days" and fire twice');

/* ----------------------------------------------------------------- the bleed */

suite('alerts — the bleed check fires when fees stop covering it');
{
  /*
   * Chosen so the answer is known before the module is asked. With daily moves of +/-4%:
   *   sigma  = 0.04 * sqrt(90/89) * sqrt(365)        ~ 0.7685
   *   bleed  = sigma^2 / 8                           ~ 7.38%
   * and at 10m daily volume on 50m TVL with a 0.05% fee the pool pays
   *   fees   = (10/50) * 0.0005 * 365 * 100          = 3.65%
   * so fees cover about half the bleed and this must fire.
   */
  const ctx = context(loud(0.04));
  const sigma = annual(altSd(0.04, 90));
  const r = evaluateBleed(position(), pool({ volume24h: 10_000_000 }), ctx);

  check('it fires', r.fired.length === 1, JSON.stringify(r.problem));
  check('it reports no problem', r.problem === null);
  near('the volatility is the series volatility', r.detail.sigma, sigma, 1e-6);
  near('the bleed is sigma-squared-over-eight', r.detail.lvrApr, (sigma * sigma / 8) * 100, 1e-6);
  near('the fee APR is volume over TVL times the fee', r.detail.feeApr, 3.65, 1e-9);
  check('the net is negative', r.detail.netApr < 0);
  check('the verdict is bad', r.detail.verdict === 'bad');
  check('the headline says fees no longer cover it',
    /no longer cover/.test(r.fired[0].title), r.fired[0].title);
  check('the message names both assets', /WETH\/USDC/.test(r.fired[0].text));
  check('the message gives the volatility', /76\.8%/.test(r.fired[0].text), r.fired[0].text);

  /*
   * The figures must be the shipped ones, not a second implementation. If js/lvr.js ever changes
   * how it annualises or scales, this check goes red rather than the alert quietly disagreeing
   * with the page it tells people to open.
   */
  near('the bleed agrees with LP.lvr.lvrApr', r.detail.lvrApr, ctx.LP.lvr.lvrApr(sigma), 1e-12);
  check('the verdict agrees with LP.lvr.verdictFor',
    r.detail.verdict === ctx.LP.lvr.verdictFor(r.detail.ratio).key);
  near('the breakeven agrees with LP.lvr.breakevenVol',
    r.detail.breakeven, ctx.LP.lvr.breakevenVol(r.detail.feeApr), 1e-12);
}

suite('alerts — and stays quiet when they comfortably do');
{
  // Same pair, but 200m of daily volume: fees 73%, bleed 7.4%, roughly 10x cover.
  const ctx = context(loud(0.04));
  const r = evaluateBleed(position(), pool({ volume24h: 200_000_000 }), ctx);
  check('nothing fires', r.fired.length === 0);
  check('no problem is reported', r.problem === null);
  check('but the figures are still computed, so the run can log them', r.detail !== null);
  check('and they say it clears', r.detail.ratio > 2, String(r.detail.ratio));
}

suite('alerts — a concentrated pool is measured by its depth, not its TVL');
{
  const ctx = context(loud(0.04));
  const busy = { volume24h: 200_000_000 };
  const even = evaluateBleed(position(), pool(busy), ctx);
  const deep = evaluateBleed(position(), pool({ ...busy, depthUsd: 500_000_000 }), ctx);
  near('ten times the depth is a tenth of the fees', deep.detail.feeApr * 10, even.detail.feeApr, 1e-9);
  check('which can be the difference between clearing it and not', even.fired.length === 0 && deep.detail.ratio < even.detail.ratio);
  const blind = evaluateBleed(position(), pool({ ...busy, depthUsd: null }), ctx);
  check('unread depth is reported, not guessed', blind.fired.length === 0 && /could not be read/.test(blind.problem || ''));
}

suite('alerts — the warn band is distinct from the bad band');
{
  /*
   * Two keys, because the point of an edge-triggered alert is to speak when something changes.
   * A position that slips from clearing to barely clearing to not clearing should say so twice,
   * not once and not every half hour.
   */
  const a = evaluateBleed(position(), pool({ volume24h: 10_000_000 }), context(loud(0.04)));

  /*
   * The marginal case is derived, not guessed. A first attempt picked the volatility by eye and
   * landed at 7.9x -- comfortably clearing -- so the check asserted the warn band against a pool
   * that was never in it. Solving for the volume that puts the fee APR at 1.1x the bleed cannot
   * drift that way, and the band assertion below confirms where it actually landed.
   */
  const sigma = annual(altSd(0.04, 90));
  const bleedPct = (sigma * sigma / 8) * 100;
  // Inverts feeApr = (volume / tvl) * (fee/100) * 365 * 100 for this fixture's 50m and 0.05%.
  const volumeForFeeApr = (aprPct) => (aprPct / 100) * 50_000_000 / (0.0005 * 365);
  const b = evaluateBleed(position(),
    pool({ volume24h: volumeForFeeApr(bleedPct * 1.1) }), context(loud(0.04)));

  const bFired = b.fired[0] || {};
  check('the severe case is keyed bad', a.fired[0].key === 'bleed-bad');
  check('the marginal case fires too', b.fired.length === 1, JSON.stringify(b.detail));
  check('it really is in the warn band', b.detail.ratio >= 1 && b.detail.ratio < 1.2,
    String(b.detail.ratio));
  check('and is keyed warn', bFired.key === 'bleed-warn', bFired.key);
  check('the two keys differ, so crossing from one to the other is a new event',
    a.fired[0].key !== bFired.key);
  check('the marginal headline is softer', /barely/i.test(bFired.title || ''), bFired.title);
  check('the marginal case is still net positive', b.detail.netApr > 0);
}

suite('alerts — emissions are excluded, because a subsidy is not a reason the pool works');
{
  /*
   * The pool state the runner holds carries no reward APR, so there is nothing to accidentally
   * add. This pins the consequence: a pool paying a large token incentive still fires on its
   * swap fees alone, and the message says so rather than implying the position is losing money.
   */
  const ctx = context(loud(0.04));
  const r = evaluateBleed(position(), pool({ volume24h: 10_000_000, apyReward: 999 }), ctx);
  check('a reward APR on the pool object changes nothing', r.fired.length === 1);
  near('the fee APR is unchanged by it', r.detail.feeApr, 3.65, 1e-9);
  check('and the message says incentives were left out',
    /incentives/.test(r.fired[0].text));
}

suite('alerts — it refuses rather than guessing');
{
  const base = pool({ volume24h: 10_000_000 });

  const noTable = evaluateBleed(position(), base, { LP: context(loud(0.04)).LP, vol: null });
  check('a missing table does not fire', noTable.fired.length === 0);
  check('and says why', /missing or unreadable/.test(noTable.problem || ''), noTable.problem);

  /*
   * The dangerous case. A stale table still returns a number, and that number looks exactly as
   * authoritative as a fresh one -- so this must refuse, not fire. An exit recommendation built
   * on two-month-old volatility is worse than no recommendation.
   */
  const stale = evaluateBleed(position(), base, context(loud(0.04), { ageDays: 40 }));
  check('a stale table does not fire', stale.fired.length === 0);
  check('and says how old it is', /40 days old/.test(stale.problem || ''), stale.problem);
  check('and points at the cause', /refresh workflow/.test(stale.problem || ''));

  const ctx = context(loud(0.04));

  const noTokens = evaluateBleed(position(), pool({ tokens: [WETH, null] }), ctx);
  check('a pool with one token address does not fire', noTokens.fired.length === 0);
  check('and says so', /token addresses/.test(noTokens.problem || ''), noTokens.problem);

  const unknownChain = evaluateBleed(position({ network: 'nowhere' }), base, ctx);
  check('an unmapped chain does not fire', unknownChain.fired.length === 0);
  check('and names it', /nowhere/.test(unknownChain.problem || ''), unknownChain.problem);

  const unpriced = evaluateBleed(position(), pool({ tokens: [WETH, '0xdeadbeef'] }), ctx);
  check('a token with no history does not fire', unpriced.fired.length === 0);
  check('and says which side is missing',
    /price history/.test(unpriced.problem || ''), unpriced.problem);

  /*
   * Fee APR scales linearly with the swap fee, so an assumed fee decides the verdict rather than
   * informing it. An unrecognised DEX with no reported fee must therefore decline.
   */
  const guessedFee = evaluateBleed(position(),
    pool({ feePct: null, dexId: 'a-dex-nobody-has-heard-of', name: 'AAA / BBB' }), ctx);
  check('an assumed swap fee does not fire', guessedFee.fired.length === 0);
  check('and says the fee APR would have been a guess',
    /guess/.test(guessedFee.problem || ''), guessedFee.problem);

  const noVolume = evaluateBleed(position(), pool({ volume24h: NaN }), ctx);
  check('missing volume does not fire', noVolume.fired.length === 0);

  const noTvl = evaluateBleed(position(), pool({ tvl: 0 }), ctx);
  check('zero TVL does not fire', noTvl.fired.length === 0);
}

suite('alerts — a steady pair cannot fail a test about volatility');
{
  /*
   * Two stablecoins. The bleed is rounding error, and a ratio against rounding error is a number
   * with no meaning -- this is the same floor that stopped the screener ranking stablecoins by
   * quantisation noise at 31,664x. Here it has to mean silence, not a fired alert.
   */
  const ctx = context({
    [`ethereum:${WETH}`]: { s: 'USDC', r: alt(0.0002, 90) },
    [`ethereum:${USDC}`]: { s: 'USDT', r: zeros(90) }
  });
  const r = evaluateBleed(position(), pool({ volume24h: 1000 }), ctx);
  check('a near-zero volatility does not fire, however thin the fees',
    r.fired.length === 0, JSON.stringify(r.detail));
  check('and it is not reported as a problem either — there is nothing wrong',
    r.problem === null);
  check('but it is still reported as negligible, so a silent check is not mistaken for a ' +
    'broken one', r.detail !== null && r.detail.negligible === true);
  check('and it carries no ratio, because a ratio against rounding error has no meaning',
    r.detail.ratio === undefined);
}

suite('alerts — short history is refused, not extrapolated');
{
  const ctx = context({
    [`ethereum:${WETH}`]: { s: 'WETH', r: alt(0.04, 10) },
    [`ethereum:${USDC}`]: { s: 'USDC', r: zeros(10) }
  });
  const r = evaluateBleed(position(), pool({ volume24h: 10_000_000 }), ctx);
  check('ten days of history does not fire', r.fired.length === 0);
  check('and says how many days it had', /10 overlapping days/.test(r.problem || ''), r.problem);
}

suite('alerts — a chain whose name is not "Ethereum"');
{
  // The map turns GeckoTerminal's "bsc" into DefiLlama's "BSC", which keys as "bsc".
  const LP = loadBrowserModules(undefined, { fetch: async () => { throw new Error('offline'); } });
  LP.vol.load(table({
    'bsc:0xaaa': { s: 'ETH', r: alt(0.04, 90) },
    'bsc:0xbbb': { s: 'BTCB', r: alt(0.04, 90) }
  }));
  const r = evaluateBleed(
    position({ network: 'bsc' }),
    pool({ tokens: ['0xAAA', '0xBBB'], dexId: 'pancakeswap_v3', feePct: 0.05,
           volume24h: 10_000_000 }),
    { LP, vol: LP.vol });
  check('the chain map is used rather than a second copy of it', r.problem === null, r.problem);
  check('two assets that move together have almost no pair volatility',
    r.detail !== null && r.detail.sigma < 1e-9, JSON.stringify(r.detail));
  check('so a perfectly correlated pair does not fire', r.fired.length === 0);
  check('and is reported as negligible rather than dropped', r.detail.negligible === true);
}

/* ------------------------------------------------- the pre-existing checks */

suite('alerts — range checks');
{
  const pos = position({ entryPrice: 2400, rangePct: 10 });     // 2160 - 2640
  const below = evaluate(pos, pool({ price: 2000 }));
  check('a price under the floor fires', below.some((f) => f.key === 'range-below'));
  const above = evaluate(pos, pool({ price: 2800 }));
  check('a price over the ceiling fires', above.some((f) => f.key === 'range-above'));
  const inside = evaluate(pos, pool({ price: 2400 }));
  check('a price in the middle does not', !inside.some((f) => f.key.startsWith('range-')));
  const near1 = evaluate(pos, pool({ price: 2620 }));
  check('a price close to the ceiling warns', near1.some((f) => f.key === 'range-near'));
  check('the two edges share one key, so drifting across the middle does not re-fire',
    evaluate(pos, pool({ price: 2180 })).some((f) => f.key === 'range-near'));
  const noRange = evaluate(position(), pool({ price: 2000 }));
  check('a position with no range declared gets no range alerts',
    !noRange.some((f) => f.key.startsWith('range-')));
}

suite('alerts — volume and dilution');
{
  const thin = evaluate(position(), pool({ volume24h: 1_000_000, tvl: 50_000_000 }));
  check('V/R under the benchmark fires', thin.some((f) => f.key === 'vr-low'));
  const busy = evaluate(position(), pool({ volume24h: 40_000_000, tvl: 50_000_000 }));
  check('V/R over it does not', !busy.some((f) => f.key === 'vr-low'));

  const diluted = evaluate(position({ tvlAtEntry: 10_000_000 }), pool({ tvl: 50_000_000 }));
  const d = diluted.find((f) => f.key === 'tvl-grown');
  check('a pool that grew well past entry fires', !!d);
  check('and states the multiple', d && /5\.0×/.test(d.text), d && d.text);
  const same = evaluate(position({ tvlAtEntry: 49_000_000 }), pool({ tvl: 50_000_000 }));
  check('a pool that barely moved does not', !same.some((f) => f.key === 'tvl-grown'));
}

suite('alerts — campaigns and expiries');
{
  const nowSec = Date.now() / 1000;
  const c = evaluateCampaigns(position(),
    [{ name: 'OP incentives', apr: 36.5, latestCampaignEnd: nowSec + 10 * 86400 }], nowSec);
  check('a campaign ending in ten days fires', c.length === 1);
  check('and is keyed on its bucket', c[0].key === 'campaign-ends-14', c[0] && c[0].key);
  check('and discounts the quoted APR to what is left of the term',
    /1\.00% of capital/.test(c[0].text), c[0].text);

  const far = evaluateCampaigns(position(),
    [{ name: 'OP incentives', apr: 36.5, latestCampaignEnd: nowSec + 200 * 86400 }], nowSec);
  check('a campaign ending in 200 days is silent', far.length === 0);

  const undated = evaluateCampaigns(position(), [{ name: 'no end date' }], nowSec);
  check('a campaign with no end date is skipped rather than throwing', undated.length === 0);

  const expired = evaluatePendle(position(),
    { expiry: new Date(Date.now() - DAY).toISOString(), name: 'PT-stETH' }, nowSec);
  check('an expired Pendle market fires', expired.length === 1);
  check('and is keyed as expired', expired[0].key === 'pendle-expired');

  const soon = evaluatePendle(position(),
    { expiry: new Date(Date.now() + 6 * DAY).toISOString(), name: 'PT-stETH', impliedApy: 0.12 },
    nowSec);
  check('a market six days out fires in the 7 bucket', soon[0].key === 'pendle-expiry-7',
    soon[0] && soon[0].key);

  const bad = evaluatePendle(position(), { expiry: 'not a date', name: 'PT-x' }, nowSec);
  check('an unparseable expiry is skipped rather than throwing', bad.length === 0);
}

report();
