/*
 * Tests for loss-versus-rebalancing.
 *
 * The important one here is the simulation. sigma^2/8 is a closed form copied out of a paper,
 * and a closed form that tidy is exactly the kind of thing that survives a transcription error
 * looking perfectly reasonable -- an 8 that should be a 4 still produces a plausible percentage.
 * So rather than assert the formula against itself, this rebuilds the quantity it is supposed to
 * describe, step by step, from the pool's own arithmetic, and checks the two agree.
 *
 * The rebuild: a pool at price P holds x = sqrt(k/P), y = sqrt(kP). When the price moves to P',
 * an arbitrageur takes the pool back onto the curve. What the pool lost by trading, rather than
 * holding its reserves and marking them to market, is
 *
 *     (x*P' + y) - 2*sqrt(kP')  =  sqrt(kP) * (sqrt(r) - 1)^2,   r = P'/P
 *
 * which is non-negative by AM-GM and zero only when the price did not move. Summing that over a
 * simulated path and comparing the total against sigma^2/8 * V * T tests the formula against an
 * independent construction. Nothing in the simulation refers to sigma^2/8.
 */
import { loadLP, suite, check, near, report } from './harness.mjs';

const LP = loadLP(['util', 'lvr']);
const L = LP.lvr;

/* ------------------------------------------------------------------- basics */

suite('lvr — the rate');
near('80% volatility costs 8% a year', L.lvrApr(0.8), 8, 1e-9);
near('100% volatility costs 12.5%', L.lvrApr(1.0), 12.5, 1e-9);
near('5% daily vol matches the textbook 3.125 bp a day',
  // sigma_daily^2 / 8, in basis points: 0.05^2/8 = 0.0003125 -> 3.125bp
  (0.05 * 0.05) / 8 * 1e4, 3.125, 1e-9);
near('a pegged pair bleeds almost nothing', L.lvrApr(0.02), 0.005, 1e-9);
check('zero volatility costs nothing', L.lvrApr(0) === 0);
check('the rate is a fraction, the APR is a percent',
  Math.abs(L.lvrRate(0.8) * 100 - L.lvrApr(0.8)) < 1e-12);

suite('lvr — bad input is refused rather than guessed at');
check('null volatility gives null', L.lvrApr(null) === null);
check('undefined gives null', L.lvrApr(undefined) === null);
check('NaN gives null', L.lvrApr(NaN) === null);
check('Infinity gives null', L.lvrApr(Infinity) === null);
check('a negative volatility is refused, not squared into a positive',
  L.lvrApr(-0.5) === null);
check('breakeven refuses a negative fee APR', L.breakevenVol(-1) === null);
check('breakeven refuses NaN', L.breakevenVol(NaN) === null);

/* ------------------------------------------------------- the inverse is real */

suite('lvr — breakeven volatility inverts the cost');
for (const feeApr of [0.5, 2, 8, 12.5, 40]) {
  const sigma = L.breakevenVol(feeApr);
  near('a pool paying ' + feeApr + '% breaks even at its own sigma',
    L.lvrApr(sigma), feeApr, 1e-9);
}
near('12.5% APR breaks even at 100% volatility', L.breakevenVol(12.5), 1.0, 1e-9);
check('breakeven rises with the fee APR',
  L.breakevenVol(2) < L.breakevenVol(8) && L.breakevenVol(8) < L.breakevenVol(32));

/* ------------------------------------- the formula, rebuilt from the pool ---- */

suite('lvr — the closed form matches a simulated pool');
{
  /*
   * A seeded normal, so a failure is reproducible rather than a mood.
   *
   * mulberry32, which does all of its arithmetic in 32 bits via Math.imul. The obvious
   * textbook LCG -- seed = (1103515245 * seed + 12345) % 2^31 -- cannot be written directly in
   * JavaScript: that product reaches about 2.4e18, far past the 2^53 where Number stops being
   * an exact integer, so the low bits are silently rounded away. The first draft used it and
   * every simulated figure came out 3.6% high, with the same bias at every volatility, which is
   * what a broken uniform looks like rather than what a broken formula looks like.
   */
  let seed = 123456789;
  const rand = () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => {
    // Box-Muller; both uniforms are strictly inside (0,1).
    const u1 = Math.max(rand(), 1e-12);
    const u2 = rand();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  /**
   * Walk a GBM and accumulate what the pool hands to arbitrage at each step, as a RATE.
   *
   * The normalisation is the whole subtlety, and getting it wrong is what made the first
   * version of this test fail against correct code. sigma^2/8 is an instantaneous rate on the
   * pool's value AT THAT MOMENT, so each step's loss has to be divided by the pool's value at
   * that step, not by the value it started the year with. In dollars the step costs
   *
   *     (x*P' + y) - 2*sqrt(kP')  =  (V_t / 2) * (sqrt(r) - 1)^2
   *
   * so as a fraction of V_t it is simply (sqrt(r) - 1)^2 / 2, and k and P drop out entirely --
   * which is the module's size-independence claim falling out of the arithmetic rather than
   * being asserted.
   *
   * Dividing by the STARTING value instead measures something real but different: see the
   * integrated-drag test below.
   */
  function simulateRate(sigmaAnnual, years, stepsPerYear, paths) {
    const dt = 1 / stepsPerYear;
    const steps = Math.round(years * stepsPerYear);
    let total = 0;
    for (let p = 0; p < paths; p++) {
      let acc = 0;
      for (let i = 0; i < steps; i++) {
        // Driftless in price: the LVR result is stated for the martingale case.
        const r = Math.exp(sigmaAnnual * Math.sqrt(dt) * normal()
                           - 0.5 * sigmaAnnual * sigmaAnnual * dt);
        const sr = Math.sqrt(r);
        acc += ((sr - 1) * (sr - 1)) / 2;
      }
      total += acc / years;
    }
    return total / paths;
  }

  /*
   * Check the generator before trusting anything built on it. The previous version of this
   * block would have passed its simulation tolerance at 6% while quietly feeding a biased
   * distribution into every figure, so the draws are now verified first.
   */
  {
    let s = 0, ss = 0, s4 = 0;
    const N = 200000;
    for (let i = 0; i < N; i++) { const z = normal(); s += z; ss += z * z; s4 += z * z * z * z; }
    near('the seeded normals have mean zero', s / N, 0, 0.01);
    near('and unit variance, which is what the simulation depends on', ss / N, 1, 0.01);
    near('and the fourth moment of a normal, so they are not merely scaled', s4 / N, 3, 0.1);
  }

  // Many small steps and several paths: the estimator's relative error is about sqrt(2/N).
  for (const sigma of [0.3, 0.8, 1.5]) {
    const simulated = simulateRate(sigma, 1, 20000, 8) * 100;
    const closedForm = L.lvrApr(sigma);
    const relErr = Math.abs(simulated - closedForm) / closedForm;
    check('sigma=' + sigma + ': simulation agrees with sigma^2/8 within 3%',
      relErr < 0.03,
      'simulated ' + simulated.toFixed(3) + '% vs closed form ' + closedForm.toFixed(3) +
      '% (relative error ' + (relErr * 100).toFixed(2) + '%)');
  }

  /*
   * The rate is not the year's total, and the gap is not a bug.
   *
   * Because the pool's value is proportional to sqrt(P) and the price is a martingale, the
   * pool's expected value drifts DOWN: E[V_t] = V_0 * exp(-sigma^2 t / 8). Integrating the rate
   * against that gives a one-year drag of 1 - exp(-sigma^2/8) measured against the starting
   * capital, which is strictly less than sigma^2/8.
   *
   * This is recorded because it is exactly the trap the first draft of this test fell into:
   * measuring the integral, finding it short, and concluding the formula was wrong. Anyone
   * tempted to "correct" lvrApr against a year-total simulation should read this first.
   */
  {
    const sigma = 1.5;
    const rate = L.lvrRate(sigma);                 // 0.28125
    const integratedDrag = 1 - Math.exp(-rate);    // ~0.2452
    check('the integrated one-year drag is below the instantaneous rate',
      integratedDrag < rate, integratedDrag + ' vs ' + rate);
    near('and follows 1 - exp(-sigma^2/8)', integratedDrag, 0.24518, 1e-4);
    check('at low volatility the two nearly coincide, which is why it is easy to miss',
      Math.abs((1 - Math.exp(-L.lvrRate(0.2))) - L.lvrRate(0.2)) < 1e-4);
  }

  // And the shape: the cost is quadratic in volatility, not linear.
  const a = L.lvrApr(0.4), b = L.lvrApr(0.8);
  near('doubling volatility quadruples the bleed', b / a, 4, 1e-9);
}

/* ------------------------------------------------------------ concentration */

suite('lvr — concentration levers the edge rather than creating one');
{
  const feeApr = 10, vol = 1.0;              // 10% fees, 12.5% bleed: a losing pool
  const full = feeApr - L.lvrApr(vol);
  check('the full-range pool is behind', full < 0, 'net ' + full.toFixed(2) + '%');

  const narrow = L.levered(feeApr, vol, 4, 1);
  check('a 4x range multiplies both sides', narrow.feeApr === 40 && narrow.lvrApr === 50);
  check('so the shortfall is multiplied too, not fixed',
    narrow.netApr < full, 'levered ' + narrow.netApr + ' vs full ' + full);
  near('and exactly by the efficiency factor', narrow.netApr, full * 4, 1e-9);

  // The ratio is the invariant: that is the whole point of the panel's claim.
  const ratioFull = feeApr / L.lvrApr(vol);
  const ratioNarrow = narrow.feeApr / narrow.lvrApr;
  near('the fee-to-bleed ratio survives concentration', ratioNarrow, ratioFull, 1e-12);

  const withTau = L.levered(feeApr, vol, 4, 0.5);
  near('and survives time out of range as well',
    withTau.feeApr / withTau.lvrApr, ratioFull, 1e-12);
  near('tau scales both sides', withTau.netApr, full * 4 * 0.5, 1e-9);

  check('tau is clamped to a fraction', L.levered(feeApr, vol, 2, 5).tau === 1);
  check('a missing tau is treated as fully in range', L.levered(feeApr, vol, 2, null).tau === 1);
  check('bad efficiency is refused', L.levered(feeApr, vol, null, 1) === null);

  // A winning pool: the same lever, pointed the other way.
  const win = L.levered(20, 0.8, 3, 1);      // 20% fees vs 8% bleed
  check('a positive edge multiplies upward', win.netApr > 20 - 8);
}

/* ---------------------------------------------------------------- verdicts */

suite('lvr — the verdict tracks the ratio');
check('comfortably above is good', L.verdictFor(2.5).key === 'good');
check('just above is good', L.verdictFor(1.3).key === 'good');
check('a whisker above breakeven is a warning, not a pass',
  L.verdictFor(1.05).key === 'warn');
check('below breakeven is bad', L.verdictFor(0.8).key === 'bad');
check('far below is still bad', L.verdictFor(0.1).key === 'bad');
check('an unknown ratio says so rather than guessing',
  L.verdictFor(null).key === 'unknown');
check('exactly breakeven does not read as a pass', L.verdictFor(1).key === 'warn');

/* ------------------------------------------------------------ assess/render */

suite('lvr — assess reads an analysis result');
{
  const result = (over) => Object.assign({
    stats: { volAnnual: 0.8, days: 90 },
    fees: { aprFullRange: 20 },
    isCl: false,
    range: null
  }, over || {});

  const a = L.assess(result());
  near('the bleed comes from the measured volatility', a.lvrApr, 8, 1e-9);
  near('the net is fees minus bleed', a.netApr, 12, 1e-9);
  near('the ratio is fees over bleed', a.ratio, 2.5, 1e-9);
  check('and the verdict follows it', a.verdict.key === 'good');
  check('ninety days of history is not flagged as thin', a.thinHistory === false);

  check('a missing volatility gives nothing rather than a zero',
    L.assess(result({ stats: null })) === null);
  check('a missing fee APR gives nothing',
    L.assess(result({ fees: { aprFullRange: null } })) === null);
  check('no result at all gives nothing', L.assess(null) === null);

  const thin = L.assess(result({ stats: { volAnnual: 0.8, days: 9 } }));
  check('a short history is flagged as thin', thin.thinHistory === true);

  // A pegged pair: no bleed to speak of, and no division by zero either.
  const pegged = L.assess(result({ stats: { volAnnual: 0, days: 60 } }));
  check('zero volatility does not divide by zero', pegged.ratio === null);
  check('and reads as fine rather than as unknown', pegged.verdict.key === 'good');

  // Concentrated: the levered block appears only when there is a range to lever.
  const cl = L.assess(result({
    isCl: true,
    range: { efficiency: 4, backtest: { pctTimeInRange: 50 } }
  }));
  check('a concentrated position gets the levered comparison', cl.levered !== null);
  near('which carries the efficiency', cl.levered.efficiency, 4, 1e-12);
  near('and the time in range', cl.levered.tau, 0.5, 1e-12);
  check('a full-range pool gets no levered block', L.assess(result()).levered === null);
  check('a concentrated pool with no backtest still levers on efficiency alone',
    L.assess(result({ isCl: true, range: { efficiency: 2, backtest: null } })).levered.tau === 1);
}

suite('lvr — render');
{
  const r = {
    stats: { volAnnual: 1.2, days: 120 },
    fees: { aprFullRange: 9 },
    isCl: true,
    range: { efficiency: 3, backtest: { pctTimeInRange: 70 } }
  };
  const html = L.render(r);
  check('a panel is produced', html.length > 0);
  check('it names the measured volatility', /120%/.test(html), html.slice(0, 200));
  check('it warns when the edge is negative, and says why concentrating is worse',
    /faster loss/.test(html));
  check('it always states the upper-bound caveat', /upper bound/.test(html));
  check('nothing renders as undefined or NaN',
    !/undefined|NaN/.test(html), (html.match(/.{0,40}(undefined|NaN).{0,40}/) || [''])[0]);

  check('a result it cannot assess renders nothing at all',
    L.render({ stats: null, fees: { aprFullRange: 5 } }) === '');

  const positive = L.render({
    stats: { volAnnual: 0.3, days: 90 }, fees: { aprFullRange: 15 },
    isCl: true, range: { efficiency: 2, backtest: { pctTimeInRange: 90 } }
  });
  check('a winning pool is told it is worth multiplying',
    /worth multiplying/.test(positive));
  check('and is not shown the loss warning', !/faster loss/.test(positive));

  const thinHtml = L.render({
    stats: { volAnnual: 0.5, days: 8 }, fees: { aprFullRange: 5 }, isCl: false, range: null
  });
  check('a thin history is disclosed in the panel', /three weeks/.test(thinHtml));
}

report();
