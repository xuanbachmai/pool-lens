/*
 * Loss-versus-rebalancing: what the pool actually pays to arbitrageurs.
 *
 * Impermanent loss is the famous number, and it is the wrong one to budget against. IL compares
 * two endpoints -- where the pool left you, against where simply holding would have -- and it is
 * path-independent, so it says nothing about what the position cost on the way there. A pool can
 * wander for a month, come back to the price it started at, report exactly zero impermanent
 * loss, and have handed a great deal of money to arbitrageurs in the meantime.
 *
 * Loss-versus-rebalancing measures that handover directly. Whenever the outside price moves, the
 * pool is briefly quoting a stale one, and whoever trades against it first keeps the difference.
 * That is not an occasional accident to be designed away; it is the mechanism by which an AMM
 * learns the price at all, and it runs continuously, in both directions, whatever the price
 * eventually does.
 *
 * For a constant-product pool the rate has a famously tidy closed form. With V(P) = 2*sqrt(kP),
 *
 *     LVR = (sigma^2 * P^2 / 2) * |V''(P)|
 *         = (sigma^2 * P^2 / 2) * (1/2) * sqrt(k) * P^(-3/2)
 *         = (sigma^2 / 4) * sqrt(kP)
 *         = sigma^2 * V / 8
 *
 * so as a RATE it is sigma^2 / 8 per year, and the pool's size cancels out entirely. A pair
 * running at 80% annualised volatility bleeds 0.8^2/8 = 8% a year to arbitrage before a single
 * cent of fees arrives. That is the bar the fee APR has to clear, and it is a good deal harsher
 * than the bar every other calculator sets.
 *
 * Which gives the number this module exists to print: the volatility at which fees exactly cover
 * the bleed,
 *
 *     sigma* = sqrt(8 * feeApr)
 *
 * Below it the pool pays you. Above it the arbitrageurs are paid out of your deposit, and the
 * APR on the screen is gross of a cost nobody shows you.
 *
 * Source: Milionis, Moallemi, Roughgarden and Zhang, "Automated Market Making and
 * Loss-Versus-Rebalancing" (2022). The derivation above is theirs. The arithmetic is re-checked
 * against an independent numerical simulation in test/lvr.test.mjs rather than taken on trust,
 * because a closed form this tidy is exactly the kind of thing that gets transcribed wrong.
 *
 * What this is NOT, said plainly, because a confident cost estimate is its own kind of lie:
 *
 *   - sigma^2/8 assumes the price is a geometric Brownian motion and that arbitrage is both
 *     continuous and costless. Neither holds. The fee tier itself deters small arbitrage, so
 *     realised LVR comes in UNDER this figure -- read it as an upper bound on the bleed, not as
 *     a measurement of it.
 *   - sigma is measured from this pool's own daily closes over the history window, so a short or
 *     thin history gives a noisy estimate. It is then squared, which doubles the relative error.
 *     Under about three weeks of bars the number is an impression, not a figure.
 *   - LVR is a cost, not a verdict. A pool can be worth providing to while losing to arbitrage,
 *     if emissions or a peg or a directional view pay for it. Those have their own panels, and
 *     this one deliberately does not try to net them off.
 */
window.LP = window.LP || {};

LP.lvr = (function () {
  const U = () => LP.util;
  const esc = (s) => LP.util.escapeHtml(s);

  const ok = (x) => x !== null && x !== undefined && isFinite(x);

  /* ------------------------------------------------------------------- maths */

  /**
   * The LVR rate for a constant-product pool, as a fraction of pool value per year.
   *
   * Size-independent: sigma^2/8 whether the pool holds a thousand dollars or a billion. The
   * dollar cost scales with the pool, the RATE does not, which is why this takes no TVL.
   */
  function lvrRate(volAnnual) {
    if (!ok(volAnnual) || volAnnual < 0) return null;
    return (volAnnual * volAnnual) / 8;
  }

  /** The same thing in percent, so it can sit beside a fee APR without unit confusion. */
  function lvrApr(volAnnual) {
    const r = lvrRate(volAnnual);
    return r === null ? null : r * 100;
  }

  /**
   * The volatility at which a given fee APR exactly covers the bleed.
   *
   * Inverting sigma^2/8 = feeApr gives sigma* = sqrt(8 * feeApr). Returned as a fraction, to
   * match volAnnual, so 0.94 means 94% annualised.
   */
  function breakevenVol(feeAprPct) {
    if (!ok(feeAprPct) || feeAprPct < 0) return null;
    return Math.sqrt(8 * (feeAprPct / 100));
  }

  /**
   * Concentration levers the edge; it does not create one.
   *
   * A range with capital efficiency E earns E times the fees per unit of deposited capital, and
   * carries E times the arbitrage exposure that comes with them -- it is the same curve, only
   * steeper where you are standing on it. Both sides scale by the same E, so the breakeven
   * volatility is unchanged and the RATIO of fees to LVR is identical to the full-range pool's.
   *
   * The practical reading is the uncomfortable one. If the full-range pool does not clear its
   * own bleed, concentrating will not rescue it: it multiplies the shortfall. A narrow range is
   * leverage on an edge, and leverage on a negative edge is only a faster loss.
   *
   * Time in range cuts both ways too, and for once that is genuinely symmetric: out of range the
   * position earns no fees, and equally it is no longer being arbitraged -- it has been fully
   * converted into one asset and simply sits there. So both sides carry the same tau factor and
   * the ratio survives that as well.
   */
  function levered(feeAprPct, volAnnual, efficiency, tau) {
    if (!ok(feeAprPct) || !ok(volAnnual) || !ok(efficiency)) return null;
    const t = ok(tau) ? U().clamp(tau, 0, 1) : 1;
    const scale = efficiency * t;
    const fee = feeAprPct * scale;
    const bleed = lvrApr(volAnnual) * scale;
    return { scale, efficiency, tau: t, feeApr: fee, lvrApr: bleed, netApr: fee - bleed };
  }

  function verdictFor(ratio) {
    if (!ok(ratio)) return { key: 'unknown', label: 'Not enough history' };
    if (ratio >= 2) return { key: 'good', label: 'Fees clear the bleed comfortably' };
    if (ratio >= 1.2) return { key: 'good', label: 'Fees clear the bleed' };
    if (ratio >= 1) return { key: 'warn', label: 'Barely clears' };
    if (ratio >= 0.6) return { key: 'bad', label: 'Arbitrage outruns the fees' };
    return { key: 'bad', label: 'Arbitrage dominates' };
  }

  /* --------------------------------------------------------------- assessment */

  /** Pull the pieces out of an analysis result. Returns null when the history cannot support it. */
  function assess(r) {
    if (!r) return null;
    const stats = r.stats;
    const vol = stats ? stats.volAnnual : null;
    const feeApr = r.fees ? r.fees.aprFullRange : null;
    if (!ok(vol) || !ok(feeApr)) return null;

    const bleed = lvrApr(vol);
    const net = feeApr - bleed;
    // A zero-volatility pair has no bleed at all, so the ratio is unbounded rather than huge.
    const ratio = bleed > 0 ? feeApr / bleed : null;

    const days = stats && ok(stats.days) ? stats.days : null;
    const range = r.range;
    const tau = range && range.backtest && ok(range.backtest.pctTimeInRange)
      ? range.backtest.pctTimeInRange / 100 : null;

    return {
      vol,
      days,
      thinHistory: days !== null && days < 21,
      feeApr,
      lvrApr: bleed,
      netApr: net,
      ratio,
      breakevenVol: breakevenVol(feeApr),
      verdict: bleed > 0 ? verdictFor(ratio) : { key: 'good', label: 'No measurable volatility to lose to' },
      levered: (r.isCl && range && ok(range.efficiency))
        ? levered(feeApr, vol, range.efficiency, tau) : null
    };
  }

  /* ------------------------------------------------------------------ render */

  function metric(label, value, sub, cls) {
    return `<div class="metric">
      <span class="m-label">${esc(label)}</span>
      <span class="m-value${cls ? ' ' + cls : ''}">${value}</span>
      ${sub ? '<span class="m-sub">' + sub + '</span>' : ''}
    </div>`;
  }

  function render(r) {
    const a = assess(r);
    if (!a) return '';
    const u = U();

    const good = a.netApr >= 0;
    const sign = good ? 'up' : 'down';

    return `<section class="card lvr">
      <h3>Fees versus the arbitrage bleed</h3>
      <p class="muted">Impermanent loss asks where you ended up. This asks what the position paid
      on the way &mdash; the money handed to arbitrageurs every time the pool quoted a stale
      price. It is a cost that accrues whether or not the price ever comes back.</p>

      <div class="metrics">
        ${metric('Measured volatility', u.pct(a.vol * 100, 0),
          a.days !== null ? 'annualised, from ' + Math.round(a.days) + ' days of closes'
                          : 'annualised')}
        ${metric('Arbitrage cost', u.pct(a.lvrApr, 2), '&sigma;&sup2;/8, as an APR')}
        ${metric('Fee APR', u.pct(a.feeApr, 2), 'full range, before any rewards')}
        ${metric(good ? 'Net edge' : 'Net shortfall', u.signedPct(a.netApr, 2),
          'fees minus the bleed', sign)}
      </div>

      <div class="callout ${a.verdict.key === 'good' ? '' : a.verdict.key}">
        <strong>${esc(a.verdict.label)}.</strong>
        ${a.breakevenVol !== null ? `At this fee APR the pool covers its arbitrage cost up to
          <strong>${u.pct(a.breakevenVol * 100, 0)}</strong> annualised volatility.
          It is actually running at <strong>${u.pct(a.vol * 100, 0)}</strong>.` : ''}
        ${a.ratio !== null ? ` Fees are ${u.ratio(a.ratio)}&times; the bleed.` : ''}
      </div>

      ${a.levered ? `
      <h4>What concentrating does to it</h4>
      <p class="muted">A narrower range earns more fees per dollar deposited and takes on
      proportionally more of the arbitrage that produces them. Both sides scale by the same
      factor, so concentrating changes the size of the answer and not its sign.</p>
      <table>
        <thead><tr><th>Position</th><th class="num">Fee APR</th>
          <th class="num">Arbitrage cost</th><th class="num">Net</th></tr></thead>
        <tbody>
          <tr><td>Full range</td>
            <td class="num">${u.pct(a.feeApr, 2)}</td>
            <td class="num">${u.pct(a.lvrApr, 2)}</td>
            <td class="num ${a.netApr >= 0 ? 'up' : 'down'}">${u.signedPct(a.netApr, 2)}</td></tr>
          <tr><td>This range<div class="m-sub">${u.ratio(a.levered.efficiency)}&times; efficiency${
              a.levered.tau < 1 ? ', ' + u.pct(a.levered.tau * 100, 0) + ' of the window in range' : ''}</div></td>
            <td class="num">${u.pct(a.levered.feeApr, 2)}</td>
            <td class="num">${u.pct(a.levered.lvrApr, 2)}</td>
            <td class="num ${a.levered.netApr >= 0 ? 'up' : 'down'}">${u.signedPct(a.levered.netApr, 2)}</td></tr>
        </tbody>
      </table>
      <p class="fineprint">${a.netApr >= 0
        ? 'The edge is positive, so concentrating multiplies something worth multiplying. That is the case for a narrow range, and it is the only case for one.'
        : '<strong>Note the direction.</strong> The full-range edge is already negative, so a narrower range does not rescue this pool &mdash; it multiplies the shortfall. Concentration is leverage on an edge, and leverage on a negative edge is just a faster loss.'}</p>` : ''}

      <p class="fineprint"><strong>How much to trust this.</strong>
      &sigma;&sup2;/8 assumes a geometric Brownian motion and arbitrage that is continuous and
      free. Real arbitrageurs pay the fee tier too, which deters the smallest trades, so the true
      bleed sits somewhat below this figure &mdash; treat it as an upper bound rather than a
      measurement.${a.thinHistory ? ' <strong>This pool has under three weeks of history</strong>,'
        + ' and &sigma; is squared here, so the error is doubled. Read the number as an impression.' : ''}
      Emissions and rewards are not netted off; they are counted in their own panels, not hidden
      in this one.</p>
    </section>`;
  }

  return { render, assess, lvrRate, lvrApr, breakevenVol, levered, verdictFor };
})();
