/*
 * Your actual position in the pool.
 *
 * Everything else in this app answers "is this pool worth entering". This answers "given that
 * I am already in it, where do I stand and what should I do next" -- which needs three things
 * the analysis never asked for: when you entered, at what price, and how much.
 *
 * Positions are saved per pool in localStorage so they survive a reload. Storage can throw
 * (private windows, blocked site data), so every read and write is guarded and the app works
 * unchanged when it fails.
 */
window.LP = window.LP || {};

LP.position = (function () {
  const U = () => LP.util;
  const esc = (s) => LP.util.escapeHtml(s);
  const KEY = 'poollens.positions.v1';

  /* ------------------------------------------------------------------ storage */

  function readAll() {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  function writeAll(map) {
    try {
      localStorage.setItem(KEY, JSON.stringify(map));
      return true;
    } catch (e) {
      return false;   // private window or blocked storage: carry on without persisting
    }
  }

  const poolKey = (pool) => pool.network + ':' + pool.address;

  function load(pool) {
    const all = readAll();
    return all[poolKey(pool)] || null;
  }

  function save(pool, pos) {
    const all = readAll();
    all[poolKey(pool)] = pos;
    return writeAll(all);
  }

  function clear(pool) {
    const all = readAll();
    delete all[poolKey(pool)];
    return writeAll(all);
  }

  /** Every saved position, for the "other pools you're in" list. */
  function listAll() {
    const all = readAll();
    return Object.keys(all).map((k) => Object.assign({ key: k }, all[k]));
  }

  /* ------------------------------------------------------------------- state */

  const local = { result: null, draft: null, editing: false };

  function defaultsFor(r) {
    const bars = r.stats ? r.stats.bars : [];
    const price = r.pool.basePriceInQuote || (bars.length ? bars[bars.length - 1].c : 1);
    return {
      sizeUsd: r.assumptions.positionUsd,
      entryPrice: price,
      entryDate: todayIso(),
      rangePct: r.isCl ? r.assumptions.rangePct : null,
      hedged: false
    };
  }

  function todayIso() {
    const d = new Date();
    return d.toISOString().slice(0, 10);
  }

  function current(r) {
    if (local.draft) return local.draft;
    const saved = load(r.pool);
    return saved || null;
  }

  /* ----------------------------------------------------------------- analysis */

  /** Index of the first daily bar on or after the entry date. */
  function entryIndex(bars, entryDate) {
    if (!bars || !bars.length) return -1;
    const t = Date.parse(entryDate + 'T00:00:00Z');
    if (!Number.isFinite(t)) return -1;
    for (let i = 0; i < bars.length; i++) if (bars[i].t >= t) return i;
    return -1;      // entry is after the last bar, i.e. today
  }

  /** The close on a day, or null when the bars do not reach it. */
  function closeOn(bars, date) {
    const t = Date.parse(date + 'T00:00:00Z');
    if (!bars || !bars.length || !(t >= bars[0].t)) return null;
    const i = entryIndex(bars, date);
    return i < 0 ? bars[bars.length - 1].c : bars[i].c;
  }

  /**
   * How the position has actually done since entry, replayed against real bars.
   *
   * For a concentrated position this reuses the same replay the range panel runs, with the
   * range centred on the entry price rather than on today's -- which is what a real position
   * does, since you set the range when you opened it and it has not moved since.
   */
  function performance(r, pos) {
    if (!pos) return null;
    const bars = r.stats ? r.stats.bars : [];
    const lpFeeFrac = (r.fees.feePct / 100) * r.fees.lpShare;
    const tvl = r.fees.sharedWith || r.pool.tvlUsd;
    const priceNow = r.pool.basePriceInQuote;
    const entryPrice = pos.entryPrice > 0 ? pos.entryPrice : priceNow;
    const ratio = priceNow / entryPrice;

    /*
     * Sanity-check the entry price before trusting it.
     *
     * A pool's price is quoted as base-in-quote, and which token is "base" is the data
     * source's choice -- a WETH/USDC pool may be indexed as USDC/WETH, where the price is
     * 0.00037 rather than 2700. Entering the number the wrong way round (or in the wrong
     * units) produces a price ratio off by orders of magnitude, and the IL formula happily
     * returns -100% for it. That reads as a real answer and is the most dangerous kind of
     * wrong, so it is flagged rather than computed.
     */
    const plausible = entryPrice > 0 && priceNow > 0
      ? Math.abs(Math.log(entryPrice / priceNow)) <= Math.log(20) : false;

    const idx = entryIndex(bars, pos.entryDate);
    const slice = idx >= 0 ? bars.slice(idx) : [];
    const daysHeld = slice.length
      ? Math.max(1, Math.round((slice[slice.length - 1].t - slice[0].t) / 86400000) + 1)
      : 0;

    let feesPct = null, ilPct = null, inRangePct = null, replayed = false;

    // A range read from the chain is exact. One typed in is a percentage around the entry.
    const exact = pos.lo > 0 && pos.hi > pos.lo;
    const bounds = !r.isCl ? null
      : exact ? { lo: pos.lo, hi: pos.hi }
      : pos.rangePct > 0 ? { lo: entryPrice * (1 - pos.rangePct / 100),
                             hi: entryPrice * (1 + pos.rangePct / 100) }
      : null;

    if (bounds && slice.length >= 2) {
      const bt = LP.backtest.run(slice, {
        P0: entryPrice, pa: bounds.lo, pb: bounds.hi, lpFeeFrac, tvl, fixed: exact
      });
      if (bt) {
        feesPct = bt.feesPct; inRangePct = bt.pctTimeInRange; replayed = true;
        ilPct = exact ? LP.analyze.ilRange(priceNow, entryPrice, bounds.lo, bounds.hi) * 100 : bt.ilPct;
      }
    } else if (slice.length >= 2) {
      const vol = slice.reduce((a, b) => a + (b.v || 0), 0);
      feesPct = tvl > 0 ? (vol * lpFeeFrac / tvl) * 100 : null;
      ilPct = LP.analyze.ilV2(ratio) * 100;
      inRangePct = 100;
      replayed = true;
    }

    // No history to replay: fall back to the closed forms, clearly flagged.
    if (!replayed) {
      ilPct = (bounds
        ? LP.analyze.ilRange(priceNow, entryPrice, bounds.lo, bounds.hi) || 0
        : LP.analyze.ilV2(ratio)) * 100;
      feesPct = 0;
      inRangePct = null;
    }

    const netPct = (feesPct || 0) + (ilPct || 0);
    const inRangeNow = bounds ? priceNow >= bounds.lo && priceNow <= bounds.hi : true;

    return {
      entryPrice, priceNow, ratio, movePct: (ratio - 1) * 100,
      daysHeld, replayed, plausible,
      // Spelled out so the UI can say which way round it should be.
      suggestedInverse: plausible ? null : (priceNow > 0 ? 1 / entryPrice : null),
      feesPct, ilPct, netPct, inRangePct, inRangeNow,
      feesUsd: feesPct === null ? null : (feesPct / 100) * pos.sizeUsd,
      ilUsd: ilPct === null ? null : (ilPct / 100) * pos.sizeUsd,
      netUsd: (netPct / 100) * pos.sizeUsd,
      bounds,
      // Annualised, so it is comparable with the fee APR everywhere else.
      aprPct: daysHeld > 0 && feesPct !== null ? (feesPct / daysHeld) * 365 : null
    };
  }

  /* ------------------------------------------------------------------ render */

  /** The position the remembered address holds here, or null. */
  function held(r) {
    const all = LP.wallet ? LP.wallet.heldIn(r.pool) : [];
    return all.length ? Object.assign({ count: all.length }, all[0]) : null;
  }

  /*
   * What was read from the chain, then the one thing it does not say. When a position was opened
   * is in its history, and public nodes do not serve history that far back.
   */
  function renderHeld(r, h) {
    const u = U();
    return `<section class="card position">
      <h3>Your position</h3>
      <p>${esc(LP.wallet.short(h.owner))} holds ${h.valueUsd === null ? 'a position' :
        '<strong>' + u.usd(h.valueUsd) + '</strong>'} here${h.staked ? h.closed ? ', still staked in a farm that has closed' : ', staked in the farm' : ''}${
        h.count > 1 ? '. It is one of ' + h.count + ' in this pool' : ''}.
        ${h.fullRange ? 'It covers the full range.' : 'Its range is ' + u.price(h.lo) + ' to ' +
          u.price(h.hi) + ', and the price is ' + (h.inRange ? h.closed && h.staked ? 'inside it.' : '<span class="up">inside it</span>.' :
          '<strong class="down">outside it, so it is earning nothing</strong>.')}
        ${h.feesToFarm || h.feesUsd === null ? '' : u.usd(h.feesUsd) + ' in fees is waiting to be collected.'}
        ${h.rewardsUsd > 0 ? u.usd(h.rewardsUsd) + ' of ' + esc(h.reward) + ' is waiting to be claimed.' : ''}</p>
      ${!h.feesToFarm ? '' : h.closed ? `<div class="callout warn"><strong>This position is earning nothing.</strong>
        Its farm stopped paying when the exchange became Aero, and a staked position is not paid swap
        fees. The figures on this page are what it would earn unstaked.</div>` : `<div class="callout"><strong>You
        are paid in AERO, not in swap fees.</strong> The fee figures on this page are what the position
        would earn unstaked. Compare them with the AERO it builds up.</div>`}
      <p class="muted">That size and range now fill in the rest of this page. Add the day you opened
        it to see whether it has beaten holding.</p>
      ${renderForm(r, { sizeUsd: h.valueUsd === null ? r.assumptions.positionUsd : Math.round(h.valueUsd * 100) / 100,
        entryPrice: '', entryDate: '', rangePct: h.rangePct, lo: h.fullRange ? null : h.lo,
        hi: h.fullRange ? null : h.hi, fromChain: true }, true)}
    </section>`;
  }

  function render(r) {
    local.result = r;
    const pos = current(r);
    const u = U();

    const h = !pos && !local.editing ? held(r) : null;
    if (h) return renderHeld(r, h);

    if (!pos && !local.editing) {
      return `<section class="card position">
        <h3>Your position</h3>
        <p class="muted">Tell the app what you actually hold and it will track this position
        against holding the two tokens, rank the moves available to you, and work out the exact
        price levels worth watching.</p>
        <button class="btn" id="posAdd">Add my position</button>
      </section>`;
    }

    const p = pos || defaultsFor(r);
    const perf = pos ? performance(r, pos) : null;

    return `<section class="card position">
      <h3>Your position</h3>
      ${local.editing || !pos ? renderForm(r, p) : renderSummary(r, pos, perf)}
    </section>`;
  }

  function renderForm(r, p, fromWallet) {
    const fixed = p.fromChain;
    return `
      <p class="muted">Saved in this browser only — nothing leaves your machine.</p>
      <div class="fields">
        <label>Position size (USD)
          <input type="number" id="posSize" min="0" step="any" value="${p.sizeUsd}">
        </label>
        <label>Entry price (${esc(r.pool.baseSymbol || 'base')} in ${esc(r.pool.quoteSymbol || 'quote')})
          <input type="number" id="posPrice" min="0" step="any" value="${p.entryPrice}">
          <em id="posPriceNote">now ${U().price(r.pool.basePriceInQuote)}</em>
        </label>
        <label>Entry date
          <input type="date" id="posDate" value="${esc(p.entryDate)}" max="${todayIso()}">
        </label>
        ${r.isCl && !fixed ? `<label>Your range (&plusmn;%)
          <input type="number" id="posRange" min="0.5" max="95" step="0.5" value="${p.rangePct || r.assumptions.rangePct}">
          <em>around your entry price</em>
        </label>` : ''}
      </div>
      <div class="pos-actions">
        <button class="btn" id="posSave">Save position</button>
        ${fromWallet ? '' : '<button class="btn secondary" id="posCancel">Cancel</button>'}
      </div>`;
  }

  function renderSummary(r, pos, perf) {
    const u = U();
    const good = perf.netPct >= 0;
    const unitWarning = perf.plausible ? '' : `
      <div class="callout warn">
        <strong>That entry price looks wrong.</strong> You entered
        ${u.price(perf.entryPrice)} but this pool currently trades at
        ${u.price(perf.priceNow)} ${esc(r.pool.quoteSymbol || '')} per
        ${esc(r.pool.baseSymbol || '')} — a difference of orders of magnitude. The usual cause
        is entering the price the other way round: this pool is indexed as
        <strong>${esc(r.pool.baseSymbol || 'base')} / ${esc(r.pool.quoteSymbol || 'quote')}</strong>,
        so the price is how many ${esc(r.pool.quoteSymbol || 'quote')} one
        ${esc(r.pool.baseSymbol || 'base')} costs.
        ${perf.suggestedInverse ? 'Did you mean <strong>' + u.price(perf.suggestedInverse) +
          '</strong>?' : ''}
        Everything below is computed from what you entered, so treat it as meaningless until
        this is fixed.
      </div>`;
    const rangeLine = perf.bounds
      ? u.price(perf.bounds.lo) + ' – ' + u.price(perf.bounds.hi) +
        (perf.inRangeNow ? '' : ' · <strong class="down">out of range</strong>')
      : 'full range';

    return `
      ${unitWarning}
      <div class="pos-head">
        <div>
          <div class="pos-size">${u.usd(pos.sizeUsd)}</div>
          <div class="muted">entered ${esc(pos.entryDate)} at ${u.price(perf.entryPrice)} ·
            held ${perf.daysHeld} day${perf.daysHeld === 1 ? '' : 's'} · ${rangeLine}</div>
        </div>
        <div class="pos-net ${good ? 'good' : 'bad'}">
          <span>${u.signedPct(perf.netPct, 2)}</span>
          <em>vs holding · ${u.usd(perf.netUsd)}</em>
        </div>
      </div>

      <div class="metrics">
        ${m('Price move since entry', u.signedPct(perf.movePct, 2),
            u.price(perf.entryPrice) + ' → ' + u.price(perf.priceNow))}
        ${m('Fees earned', perf.feesPct === null ? '—' : u.pct(perf.feesPct, 2),
            perf.feesUsd === null ? '' : u.usd(perf.feesUsd) +
            (perf.aprPct !== null ? ' · ' + u.pct(perf.aprPct, 0) + ' APR realised' : ''))}
        ${m('Impermanent loss', perf.ilPct === null ? '—' : u.pct(perf.ilPct, 2),
            perf.ilUsd === null ? '' : u.usd(perf.ilUsd))}
        ${perf.inRangePct === null ? '' :
          m('Time in range', u.pct(perf.inRangePct, 0), 'since you entered',
            perf.inRangePct >= 70 ? '' : 'weak')}
      </div>

      ${perf.replayed
        ? '<p class="fineprint">Replayed against the pool\'s real daily bars since your entry date, ' +
          (r.fees.measured ? 'sharing fees with the liquidity at today\'s price.</p>'
            : r.fees.upperLimit ? 'using today\'s TVL for the fee share. This pool is concentrated and ' +
              'its depth could not be read, so real fees are lower, possibly by several times.</p>'
            : 'using today\'s TVL for the fee share.</p>')
        : '<p class="fineprint">No daily bars cover your entry date, so impermanent loss is computed ' +
          'from the price move alone and fees are not estimated.</p>'}

      <div class="pos-actions">
        <button class="btn secondary" id="posEdit">Edit</button>
        <button class="btn secondary" id="posClear">Remove</button>
      </div>`;
  }

  function m(label, value, sub, cls) {
    return `<div class="metric ${cls || ''}">
      <span class="m-label">${label}</span>
      <span class="m-value">${value}</span>
      ${sub ? '<span class="m-sub">' + sub + '</span>' : ''}
    </div>`;
  }

  /* ------------------------------------------------------------------- wiring */

  function wire(onChange) {
    const r = local.result;
    if (!r) return;
    const el = (id) => document.getElementById(id);

    const add = el('posAdd');
    if (add) add.addEventListener('click', () => {
      local.editing = true; local.draft = defaultsFor(r); onChange();
    });

    const edit = el('posEdit');
    if (edit) edit.addEventListener('click', () => {
      local.editing = true; local.draft = Object.assign({}, load(r.pool)); onChange();
    });

    const cancel = el('posCancel');
    if (cancel) cancel.addEventListener('click', () => {
      local.editing = false; local.draft = null; onChange();
    });

    const clearBtn = el('posClear');
    if (clearBtn) clearBtn.addEventListener('click', () => {
      clear(r.pool); local.editing = false; local.draft = null; onChange();
    });

    // Picking a date fills in that day's price, unless a price has been typed.
    const dateEl = el('posDate'), priceEl = el('posPrice'), note = el('posPriceNote');
    let typed = false;
    if (priceEl) priceEl.addEventListener('input', () => { typed = true; });
    if (dateEl && priceEl) dateEl.addEventListener('change', () => {
      if (typed) return;
      const c = closeOn(r.stats ? r.stats.bars : [], dateEl.value);
      if (c !== null) priceEl.value = Number(c.toPrecision(8));
      note.textContent = c !== null ? 'the close that day'
        : 'no price history for that day, so enter it yourself';
    });

    const saveBtn = el('posSave');
    if (saveBtn) saveBtn.addEventListener('click', () => {
      const chain = local.draft && local.draft.fromChain ? local.draft
        : !current(r) && !local.editing ? held(r) : null;
      if (chain && !(dateEl.value && parseFloat(priceEl.value) > 0)) {
        note.textContent = dateEl.value ? 'enter the price that day' : 'pick the day you opened it first';
        (dateEl.value ? priceEl : dateEl).focus();
        return;
      }
      const num = (id, dflt) => {
        const e = el(id); if (!e) return dflt;
        const v = parseFloat(e.value);
        return Number.isFinite(v) ? v : dflt;
      };
      const d = el('posDate');
      const pos = {
        sizeUsd: Math.max(1, num('posSize', r.assumptions.positionUsd)),
        entryPrice: Math.max(1e-12, num('posPrice', r.pool.basePriceInQuote)),
        entryDate: d && d.value ? d.value : todayIso(),
        rangePct: r.isCl ? U().clamp(num('posRange', r.assumptions.rangePct), 0.5, 95) : null,
        savedAt: Date.now()
      };
      if (chain) Object.assign(pos, { rangePct: chain.rangePct, fromChain: true,
        lo: chain.fullRange ? null : chain.lo, hi: chain.fullRange ? null : chain.hi });
      const ok = save(r.pool, pos);
      local.editing = false; local.draft = null;
      onChange(ok ? null : 'Could not save to this browser (private window or blocked site data). ' +
        'The position is still analysed for this session.');
      if (!ok) local.draft = pos;
    });
  }

  function reset() { local.editing = false; local.draft = null; }

  return { render, wire, reset, current, performance, load, save, clear, listAll, defaultsFor, held, closeOn };
})();
