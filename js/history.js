/*
 * What an address was worth on each day this page was opened.
 *
 * Most public nodes do not serve balances from last month, so the past cannot be looked up for free.
 * It can only be written down as it happens: one row a day, in this browser, the last reading of
 * the day winning. A reading with anything missing is not written, because a chain that failed to
 * answer would look exactly like money leaving.
 *
 * Beside the rows is a running record of each pool position: what it held when first seen, and
 * the fees that have built up since. That answers the question a pool owner has, whether the
 * position is ahead of simply holding those tokens, from the contract's own figures.
 */
window.LP = window.LP || {};

LP.history = (function () {
  const KEY = 'poollens.history.v1';
  const MAX_DAYS = 730;
  let failed = false;

  function read() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; }
  }
  function write(all) {
    try { localStorage.setItem(KEY, JSON.stringify(all)); failed = false; } catch (e) { failed = true; }
    return !failed;
  }
  const of = (all, addr) => all[addr] || { days: {}, seen: {} };

  /** The reader's own calendar day, since "yesterday" means theirs. */
  function dayOf(at) {
    const d = new Date(at), p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  const idOf = (p) => p.chain + ':' + p.manager.toLowerCase() + ':' + p.tokenId;
  const readable = (p) => p.amount0 >= 0 && p.fees0 !== null && p.fees0 !== undefined && p.rewards !== null;

  /**
   * Carry one position's record forward.
   *
   * Adding or removing liquidity starts it again, since the old amounts are no longer what is
   * being compared. When the waiting fees go down they were collected, and only what has built
   * up since is known, so the total is a floor rather than a guess.
   */
  function carry(old, p, at) {
    if (!old || old.L !== p.liquidity) {
      return { at, L: p.liquidity, a0: p.amount0, a1: p.amount1, f0: p.fees0, f1: p.fees1, e0: 0, e1: 0,
        r: p.rewards || 0, er: 0 };
    }
    const grew = (now, before) => (now >= before ? now - before : now);
    // The two tokens are collected together, so either one falling means both were taken.
    const taken = p.fees0 < old.f0 || p.fees1 < old.f1;
    // Farm rewards are claimed apart from fees, and records from before they were read have none.
    const r = p.rewards || 0, er = old.r === undefined ? 0 : (old.er || 0) + grew(r, old.r);
    return Object.assign({}, old, { r, er, f0: p.fees0, f1: p.fees1,
      e0: old.e0 + (taken ? p.fees0 : grew(p.fees0, old.f0)),
      e1: old.e1 + (taken ? p.fees1 : grew(p.fees1, old.f1)) });
  }

  /**
   * Write down a reading.
   * @param r {pools, fees, tokens, lending} in dollars, lending being lent less owed, or null when the reading was incomplete, in
   *   which case the positions that were read still move forward and no day is written
   */
  function record(addr, r, positions, at) {
    const all = read(), mine = of(all, addr);
    for (const p of positions) {
      if (readable(p)) mine.seen[idOf(p)] = carry(mine.seen[idOf(p)], p, at);
    }
    if (r) {
      // Reading more chains finds money that was there all along, and the chart must not call it a gain.
      if (r.chains && r.chains !== mine.chains) {
        if (Object.keys(mine.days).some((d) => d !== dayOf(at))) mine.wider = dayOf(at);
        mine.chains = r.chains;
      }
      mine.days[dayOf(at)] = [r.pools, r.fees, r.tokens, r.lending || 0].map((v) => Math.round(v * 100) / 100);
      const keys = Object.keys(mine.days).sort();
      keys.slice(0, Math.max(0, keys.length - MAX_DAYS)).forEach((k) => delete mine.days[k]);
      // A complete reading that no longer has a position means the position is gone.
      const open = new Set(positions.map(idOf));
      Object.keys(mine.seen).forEach((k) => { if (!open.has(k)) delete mine.seen[k]; });
    }
    all[addr] = mine;
    return write(all);
  }

  /** Every recorded day, oldest first. */
  function rows(addr) {
    const d = of(read(), addr).days;
    return Object.keys(d).sort().map((day) => ({ day, t: Date.parse(day + 'T12:00:00'),
      pools: d[day][0], fees: d[day][1], tokens: d[day][2],
      // Days written before loans were read have no fourth figure, which is not the same as zero.
      lending: d[day].length > 3 ? d[day][3] : null, total: d[day].reduce((a, v) => a + v, 0) }));
  }

  /**
   * One position against holding what it held when first seen, both at today's prices.
   * Null on the first day, when there is nothing to compare.
   */
  function versus(addr, p, at) {
    const s = of(read(), addr).seen[idOf(p)];
    if (!s || s.L !== p.liquidity || !(p.usd0 > 0) || !(p.usd1 > 0) || !readable(p)) return null;
    if (dayOf(s.at) === dayOf(at)) return null;
    const held = s.a0 * p.usd0 + s.a1 * p.usd1;
    if (!(held > 0)) return null;
    const fees = s.e0 * p.usd0 + s.e1 * p.usd1 + (s.er || 0) * (p.rewardUsd || 0);
    const now = p.amount0 * p.usd0 + p.amount1 * p.usd1 + fees;
    return { since: s.at, pct: (now / held - 1) * 100, usd: now - held, fees };
  }

  function clear(addr) {
    const all = read();
    delete all[addr];
    if (Object.keys(all).length) return write(all);
    try { localStorage.removeItem(KEY); } catch (e) { /* nothing was stored */ }
    return true;
  }

  const csv = (addr) => 'date,in_pools_usd,fees_to_collect_usd,tokens_usd,lent_less_owed_usd,total_usd\n' +
    rows(addr).map((r) => [r.day, r.pools, r.fees, r.tokens, r.lending === null ? '' : r.lending, r.total.toFixed(2)].join(',')).join('\n') + '\n';

  /* ------------------------------------------------------------------ chart */

  const U = () => LP.util;
  const nice = (t, year) => new Date(t).toLocaleDateString('en-GB',
    Object.assign({ day: 'numeric', month: 'short' }, year ? { year: 'numeric' } : {}));

  /** Three or four round numbers that cover the data. */
  function ticks(lo, hi) {
    const span = hi - lo || Math.abs(hi) * 0.1 || 1;
    const raw = span / 3, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const out = [];
    for (let v = Math.floor(lo / step) * step; v < hi + step; v += step) out.push(v);
    return out;
  }

  /** The panel. draw() fills the chart in once it is on the page and has a width. */
  function render(addr, note) {
    const list = rows(addr), u = U();
    const problem = failed ? 'This browser is not letting the page save anything, so no history can be kept.' : note;
    const warn = problem ? `<p class="scan-error" role="alert">${u.escapeHtml(problem)}</p>` : '';
    if (!list.length) return warn ? `<div class="hist"><h4>Day by day</h4>${warn}</div>` : '';
    if (list.length === 1) {
      return `<div class="hist"><h4>Day by day</h4>${warn}<p class="muted">${u.usd(list[0].total)} written
        down for ${nice(list[0].t, true)}. The chart starts with your second day, and pools show how
        they compare with holding from then on. A day is only recorded if you open this page.</p></div>`;
    }
    const a = list[0], b = list[list.length - 1], d = b.total - a.total;
    const wider = list.slice(1).find((r) => r.day === of(read(), addr).wider);
    const loans = list.some((r) => r.lending), since = list.find((r) => r.lending !== null);
    return `<div class="hist">
      <h4>Day by day</h4>
      ${warn}
      <p class="muted">${u.usd(b.total)} on ${nice(b.t)}, ${Math.abs(d) < 0.005 ? 'the same as' :
        u.usd(Math.abs(d)) + (d > 0 ? ' more than' : ' less than')} on ${nice(a.t, true)}. Money you add or take out
        moves this line too, so it shows what you have, not what you made.${loans && since !== a ? ` Loans are counted from
        ${nice(since.t)}; the days before leave out what was lent and owed.` : ''}${wider ? ` From
        ${nice(wider.t)} more chains and exchanges are read, so part of any rise that day may have been there before.` : ''}</p>
      <div class="hist-chart" id="histChart"></div>
      <details><summary>Show the ${list.length} days as a table</summary>
        <div class="table-scroll"><table><thead><tr><th>Day</th><th class="num">In pools</th>
          <th class="num">Fees and rewards</th><th class="num">Tokens</th>${loans ? '<th class="num">Lending</th>' : ''}<th class="num">Total</th></tr></thead>
        <tbody>${list.slice().reverse().map((r) => `<tr><td>${nice(r.t, true)}</td><td class="num">${u.usd(r.pools)}</td>
          <td class="num">${u.usd(r.fees)}</td><td class="num">${u.usd(r.tokens)}</td>
          ${loans ? `<td class="num">${r.lending === null ? 'Not read' : u.usd(r.lending)}</td>` : ''}
          <td class="num">${u.usd(r.total)}</td></tr>`).join('')}</tbody></table></div>
        <button class="btn secondary" id="histCsv" type="button">Download CSV</button>
      </details>
    </div>`;
  }

  let watcher = null, drawn = 0;

  function draw(addr) {
    const host = document.getElementById('histChart');
    if (watcher) { watcher.disconnect(); watcher = null; }
    if (!host) return;
    paint(host, rows(addr));
    if (typeof ResizeObserver === 'undefined') return;
    watcher = new ResizeObserver(() => { if (Math.abs(host.clientWidth - drawn) > 1) paint(host, rows(addr)); });
    watcher.observe(host);
  }

  function paint(host, list) {
    const u = U(), W = host.clientWidth, H = 220;
    drawn = W;
    if (!W || list.length < 2) return;
    const totals = list.map((r) => r.total);
    const tk = ticks(Math.min(...totals), Math.max(...totals));
    const lo = tk[0], hi = tk[tk.length - 1];
    // $98.1K three times over is not an axis. Spell the figures out when rounding hides the steps.
    const short = new Set(tk.map((v) => u.usd(v))).size === tk.length;
    const label = (v) => (short ? u.usd(v) : u.usd(v, { compact: false }));
    const L = Math.max(...tk.map((v) => label(v).length)) * 8 + 12, R = 12, T = 12, B = 30;
    const t0 = list[0].t, t1 = list[list.length - 1].t;
    const X = (t) => L + (t - t0) / (t1 - t0) * (W - L - R);
    const Y = (v) => T + (hi - v) / (hi - lo || 1) * (H - T - B);
    const pts = list.map((r) => X(r.t).toFixed(1) + ',' + Y(r.total).toFixed(1));
    const mid = W > 520 ? list.reduce((a, r) => Math.abs(r.t - (t0 + t1) / 2) < Math.abs(a.t - (t0 + t1) / 2) ? r : a) : null;
    const showMid = mid && X(mid.t) - L > 90 && W - R - X(mid.t) > 90;
    const last = list[list.length - 1];
    host.innerHTML = `<svg width="${W}" height="${H}" role="img" tabindex="0" aria-label="Total value by day,
        from ${u.usd(list[0].total)} on ${nice(t0, true)} to ${u.usd(last.total)} on ${nice(t1, true)}. Arrow keys read each day.">
      ${tk.map((v) => `<line class="hist-grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/>
        <text x="${L - 8}" y="${Y(v) + 5}" text-anchor="end">${label(v)}</text>`).join('')}
      <text x="${L}" y="${H - 6}">${nice(t0)}</text>
      ${showMid ? `<text x="${X(mid.t)}" y="${H - 6}" text-anchor="middle">${nice(mid.t)}</text>` : ''}
      <text x="${W - R}" y="${H - 6}" text-anchor="end">${nice(t1)}</text>
      <polygon class="hist-area" points="${L},${H - B} ${pts.join(' ')} ${W - R},${H - B}"/>
      <polyline class="hist-line" points="${pts.join(' ')}"/>
      ${list.length <= 40 ? list.map((r) => `<circle class="hist-dot" cx="${X(r.t)}" cy="${Y(r.total)}" r="4"/>`).join('') : ''}
      <line class="hist-cross" y1="${T}" y2="${H - B}" visibility="hidden"/>
      <circle class="hist-dot now" r="6" visibility="hidden"/>
    </svg><div class="hist-tip" role="status" hidden></div>`;

    const svg = host.firstElementChild, tip = host.lastElementChild;
    const cross = svg.querySelector('.hist-cross'), now = svg.querySelector('.hist-dot.now');
    let at = list.length - 1;
    const show = (i) => {
      at = Math.max(0, Math.min(list.length - 1, i));
      const r = list[at], x = X(r.t);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
      now.setAttribute('cx', x); now.setAttribute('cy', Y(r.total)); now.setAttribute('visibility', 'visible');
      tip.hidden = false;
      tip.innerHTML = `<strong>${u.usd(r.total)}</strong><span>${nice(r.t, true)}</span>
        <span>In pools ${u.usd(r.pools)}</span><span>Fees ${u.usd(r.fees)}</span><span>Tokens ${u.usd(r.tokens)}</span>${r.lending ? `<span>Lending ${u.usd(r.lending)}</span>` : ''}`;
      const w = tip.offsetWidth;
      tip.style.left = Math.max(0, Math.min(W - w, x + (x > W / 2 ? -w - 12 : 12))) + 'px';
    };
    const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); now.setAttribute('visibility', 'hidden'); };
    svg.addEventListener('pointermove', (ev) => {
      const x = ev.clientX - svg.getBoundingClientRect().left;
      show(list.reduce((a, r, i) => Math.abs(X(r.t) - x) < Math.abs(X(list[a].t) - x) ? i : a, 0));
    });
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('focus', () => show(at));
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (ev) => {
      const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: list.length - 1 }[ev.key];
      if (to === undefined) return;
      ev.preventDefault();
      show(to);
    });
  }

  return { record, rows, versus, clear, csv, render, draw, dayOf, ticks };
})();
