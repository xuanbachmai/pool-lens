/*
 * Pair volatility, and what it costs a pool.
 *
 * The LVR panel on an individual analysis needs one pool's price history and gets it from the
 * pool's own OHLCV. That does not scale to a screener looking at thousands of pools at once,
 * so this module works from a precomputed table of daily token returns (data/token-vol.json,
 * built by tools/token-vol.mjs) and derives any pair from it.
 *
 * The reason that works is worth stating, because it is the whole trick. An LP cares about the
 * volatility of the RATIO of its two assets, not about either one against the dollar, and those
 * differ a great deal whenever the two move together -- WETH is around 63% against USDC and
 * WBTC around 57%, but WETH/WBTC is near 28%, because most of what each one does is the same
 * thing. Combining two scalar volatilities needs a correlation. Returns do not: log(A/B)
 * differenced is logret(A) - logret(B), so subtracting the two series gives the ratio's returns
 * with the correlation already inside them. Stablecoins need no special case either -- their
 * returns are ~0, so TOKEN/STABLE collapses to the token's own volatility.
 *
 * What this is not: a forecast. It is the volatility the pair HAS been running at over the
 * window in the data file. A pair that has been quiet and is about to stop being quiet will be
 * flattered by it, which is the same limitation every realised-volatility measure has and the
 * reason the screener labels the column with its window.
 */
window.LP = window.LP || {};

LP.vol = (function () {
  let DATA = null;

  /* Must match the key the generator wrote. The data file is built from the same yields rows
   * the screener reads, so a mismatch here silently covers nothing rather than failing. */
  const slug = (chain) => String(chain || '').toLowerCase().replace(/\s+/g, '-');
  const key = (chain, token) => slug(chain) + ':' + String(token || '').toLowerCase();

  /*
   * A screener redraw assesses every visible pool, and a filter change redraws on every
   * keystroke. Pools outnumber distinct pairs about two to one, and the same WETH/USDC appears
   * on dozens of DEXes, so caching by pair rather than by pool is most of the saving for one
   * Map. Cleared whenever the table is replaced, or a reload would serve the old numbers.
   */
  const pairCache = new Map();
  /* Counting the real computations, not the cache's size. Size cannot tell a hit from a miss
   * -- the entry is written either way -- so a test watching size passes even with the cache
   * bypassed, which is how the first version of that test managed to assert nothing. */
  let computed = 0;

  function load(doc) {
    if (!doc || !doc.tokens || typeof doc.scale !== 'number') return false;
    DATA = doc;
    pairCache.clear();
    return true;
  }
  const ready = () => DATA !== null;
  const asOf = () => (DATA ? DATA.asOf : null);
  const windowDays = () => (DATA ? DATA.days : null);
  const tokenCount = () => (DATA ? Object.keys(DATA.tokens).length : 0);
  const coverage = () => (DATA && DATA.coverage ? DATA.coverage : null);

  /** Days since the table was built, or null if it does not say. */
  function ageDays(now) {
    if (!DATA || !DATA.asOf) return null;
    const t = Date.parse(DATA.asOf + 'T00:00:00Z');
    if (!Number.isFinite(t)) return null;
    const ref = now === undefined ? Date.now() : now;
    return Math.max(0, Math.floor((ref - t) / 86400000));
  }
  /* Unknown age counts as stale: a table that will not say when it was built has not earned
   * the benefit of the doubt. */
  function isStale(now) {
    const a = ageDays(now);
    return a === null || a > STALE_DAYS;
  }

  const entry = (chain, token) => (DATA ? DATA.tokens[key(chain, token)] || null : null);
  const has = (chain, token) => entry(chain, token) !== null;

  /* The estimate needs enough overlapping days to mean anything. Thirty is already generous:
   * the relative error on a standard deviation from n samples is about 1/sqrt(2n), and because
   * LVR goes as sigma SQUARED that error doubles before it reaches the answer. */
  const MIN_DAYS = 30;
  /*
   * Below this annualised volatility the bleed is not measurable, so no ratio is reported
   * against it.
   *
   * Quantising returns to a basis point leaves noise of about 1/(10000*sqrt(12)) per day, which
   * annualises to roughly 0.06%. A pair sitting at or under that is indistinguishable from a
   * perfectly rigid peg given this data, and its bleed lands around 1e-6 percent a year -- so
   * fee/bleed comes out in the tens of thousands and says nothing except that we divided by
   * almost zero. Stable pairs really do have no arbitrage problem; the honest way to report
   * that is to say the bleed is negligible, not to print a five-figure multiple.
   */
  const MIN_SIGMA = 0.02;
  /*
   * The table is a TRAILING window, so leaving it alone does not keep it correct -- it keeps
   * it wrong, and increasingly so. The refresher rebuilds it weekly; three missed runs is
   * enough that the numbers describe a market that has moved on, and the page should say so
   * rather than presenting them as current.
   */
  const STALE_DAYS = 21;
  /* Two series are compared end-to-end, which is only valid if they end together. */
  const MAX_END_GAP = 2;

  function sd(a) {
    if (a.length < 2) return null;
    let m = 0;
    for (let i = 0; i < a.length; i++) m += a[i];
    m /= a.length;
    let v = 0;
    for (let i = 0; i < a.length; i++) { const d = a[i] - m; v += d * d; }
    return Math.sqrt(v / (a.length - 1));
  }

  /**
   * Annualised volatility of tokenA priced in tokenB.
   * Returns { sigma, days, symbols } or { error } -- never a number with no provenance.
   */
  function pairVol(chain, tokenA, tokenB) {
    if (!DATA) return { error: 'The volatility table has not loaded.' };
    const ck = key(chain, tokenA) + '>' + key(chain, tokenB);
    const hit = pairCache.get(ck);
    if (hit !== undefined) return hit;
    const out = computePairVol(chain, tokenA, tokenB);
    pairCache.set(ck, out);
    return out;
  }

  function computePairVol(chain, tokenA, tokenB) {
    computed++;
    const A = entry(chain, tokenA);
    const B = entry(chain, tokenB);
    if (!A || !B) {
      return { error: 'No price history for ' + (!A && !B ? 'either token' : (!A ? 'one token' : 'the other token')) + ' in this pair.' };
    }
    if (Math.abs((A.e || 0) - (B.e || 0)) > MAX_END_GAP) {
      return { error: 'The two price feeds do not end on the same day, so they cannot be compared.' };
    }
    const n = Math.min(A.r.length, B.r.length);
    if (n < MIN_DAYS) {
      return { error: 'Only ' + n + ' overlapping days of history; at least ' + MIN_DAYS + ' are needed.' };
    }
    /* Align from the end: both were fetched over the same window, so a shorter series is a
     * younger token rather than a stale feed -- and the end-gap check above is what makes that
     * reading safe to rely on. */
    const diff = new Array(n);
    for (let i = 0; i < n; i++) {
      diff[i] = (A.r[A.r.length - n + i] - B.r[B.r.length - n + i]) / DATA.scale;
    }
    const daily = sd(diff);
    if (daily === null) return { error: 'Not enough history.' };
    return { sigma: daily * Math.sqrt(365), days: n, symbols: [A.s, B.s] };
  }

  /* One implementation of sigma^2/8, not two. LP.lvr owns it and carries the derivation. */
  function lvrAprFor(sigma) {
    if (LP.lvr && typeof LP.lvr.lvrApr === 'function') return LP.lvr.lvrApr(sigma);
    return (sigma * sigma / 8) * 100;
  }

  /**
   * What a pool's fee income looks like once the arbitrage bleed is taken off it.
   * `pool` is a DefiLlama yields row. Returns null when the pair cannot be priced -- the
   * screener shows a dash for those rather than inventing a number.
   */
  function assess(pool) {
    if (!pool) return null;
    /* Raw DefiLlama rows call it underlyingTokens; LP.llama's normalised rows call it
     * underlying. Both arrive here, so take either rather than making callers translate. */
    const toks = Array.isArray(pool.underlyingTokens) ? pool.underlyingTokens
               : (Array.isArray(pool.underlying) ? pool.underlying : null);
    if (!toks || toks.length !== 2) return null;
    const v = pairVol(pool.chain, toks[0], toks[1]);
    if (v.error) return null;

    /*
     * apyBase, not apy. apyReward is emissions, and emissions are not compensation for
     * arbitrage -- they are a separate payment that can stop. Netting a token subsidy against
     * a structural cost would make incentive farms look structurally sound, which is the exact
     * mistake this whole panel exists to prevent.
     */
    const feeApr = Number.isFinite(pool.apyBase) ? pool.apyBase : null;
    const bleed = lvrAprFor(v.sigma);
    const net = feeApr === null ? null : feeApr - bleed;
    /* Ratio is the comparable figure across pools; APR differences are not. */
    const ratio = (feeApr === null || bleed <= 0 || v.sigma < MIN_SIGMA)
      ? null : feeApr / bleed;
    const negligible = v.sigma < MIN_SIGMA;

    return {
      sigma: v.sigma, days: v.days, symbols: v.symbols,
      feeApr, lvrApr: bleed, netApr: net, ratio, negligible,
      verdict: verdictFor(ratio, net)
    };
  }

  /* Deliberately the same thresholds the single-pool LVR panel uses, so a pool does not change
   * character between the screener and its own page. */
  function verdictFor(ratio, net) {
    if (ratio === null) return net === null ? 'unknown' : (net > 0 ? 'good' : 'bad');
    if (ratio >= 2) return 'good';
    if (ratio >= 1.2) return 'good';
    if (ratio >= 1) return 'warn';
    return 'bad';
  }

  /** Load the table in a browser. Fails quietly: the screener works without it. */
  async function fetchInto(url) {
    try {
      const r = await fetch(url || 'data/token-vol.json');
      if (!r.ok) return false;
      return load(await r.json());
    } catch (e) { return false; }
  }

  return { load, fetchInto, ready, asOf, windowDays, tokenCount, coverage,
           key, has, pairVol, assess, verdictFor, MIN_DAYS, MIN_SIGMA, STALE_DAYS,
           ageDays, isStale,
           cacheSize: () => pairCache.size, computeCount: () => computed };
})();
