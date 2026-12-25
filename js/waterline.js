/*
 * The waterline: when a pool leaves you ahead of holding, drawn as a cross-section.
 *
 * Traders already call a losing position "underwater". Here that is the actual geometry. Put
 * price along the bottom and your result against simply holding up the side, and holding is a
 * flat line: the surface. Impermanent loss is zero where you entered and falls away on both
 * sides, so on its own it is a seabed with its peak just touching the surface. Fees lift the
 * whole seabed by the same amount at every price, and the part that breaks the surface is the
 * range of prices at which you beat holding. Its two shores are the break-even moves.
 *
 * Nothing is posed. The slope is LP.analyze.ilV2, the shores are LP.analyze.breakevenDivergence,
 * and fees are added to the loss the same way the analyser adds them.
 *
 * Drawn at the container's real width rather than scaled to it, so text is the size it says.
 */
window.LP = window.LP || {};

LP.waterline = (function () {

  const SPANS = [1.1, 1.25, 1.5, 2, 3, 4, 10, 25];

  /**
   * @param fee   fees earned over the period, as a fraction of the position
   * @param ratio the price now over the price at entry, or null for no marker
   * @param span  widest price multiple shown either side; chosen to fit when omitted
   */
  function model({ fee, ratio = null, span = null }) {
    const f = Math.max(0, fee || 0);
    const il = LP.analyze.ilV2;
    const be = LP.analyze.breakevenDivergence(f);
    // null means the fees cover the worst case, so there is no shore on either side.
    const shores = be === null ? null : { down: 1 + be.down, up: 1 + be.up };

    if (!span) {
      const reach = Math.max(
        shores ? Math.pow(shores.up, 1.8) : SPANS[SPANS.length - 1],
        ratio > 0 ? Math.exp(Math.abs(Math.log(ratio)) * 1.2) : 1);
      span = SPANS.find((s) => s >= reach) || SPANS[SPANS.length - 1];
    }
    const at = (r) => il(r) + f;
    return { fee: f, ratio, span, shores, at,
      loss: ratio > 0 ? il(ratio) : null, net: ratio > 0 ? at(ratio) : null };
  }

  const move = (r) => {
    const p = Math.round((r - 1) * 1000) / 10;
    const n = String(Math.abs(p) < 10 ? Math.abs(p) : Math.round(Math.abs(p)));
    return (p > 0 ? '+' : p < 0 ? '−' : '') + n + '%';
  };
  const pc = (v) => {
    const a = Math.abs(v) * 100;
    // A sliver is not nothing: "0.00%" beside a dry range would look like a contradiction.
    return a > 0 && a < 0.005 ? 'under 0.01%' : a.toFixed(a < 10 ? 2 : 1) + '%';
  };

  // Which moves get a label, most useful first. Later ones are dropped when they would collide.
  const TICKS = [0, 100, -50, 200, -67, 900, -90, 25, -20, 50, -33, 10, -10, 5, -5];

  /*
   * Each drawing names its own gradient. Two can be on the page at once, an id resolves to the
   * first, and once there is a result the first is inside the hidden landing chart, which paints
   * nothing: the dry land in every verdict came out empty.
   */
  let drawn = 0;

  function draw(m, W, H) {
    const land = 'seaLand' + (++drawn);
    const top = 72, bottom = 34;
    const PH = H - top - bottom;
    const edge = m.at(m.span);
    const vTop = Math.max(m.fee, -edge * 0.5, 0.0005);
    const vLow = Math.min(edge, -vTop * 0.25) * 1.12;
    const L = Math.log(m.span);
    const x = (r) => W / 2 + (Math.log(r) / L) * (W / 2);
    const y = (v) => top + ((vTop - v) / (vTop - vLow)) * PH;
    const y0 = y(0), floor = top + PH;
    const n = (v) => v.toFixed(1);

    const N = 160;
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const r = Math.exp(-L + (i / N) * 2 * L);
      pts.push([r, x(r), y(m.at(r))]);
    }
    const line = (a) => a.map((p) => n(p[1]) + ' ' + n(p[2])).join(' L');

    // The dry part, cut exactly at the shores rather than at the nearest sample.
    const s = m.shores;
    const lo = s ? Math.max(s.down, 1 / m.span) : 1 / m.span;
    const hi = s ? Math.min(s.up, m.span) : m.span;
    const dry = m.fee > 0
      ? [[lo, x(lo), y(m.at(lo))], ...pts.filter((p) => p[0] > lo && p[0] < hi), [hi, x(hi), y(m.at(hi))]]
      : [];

    const depth = floor - y0;
    const bands = [0, 1, 2, 3].map((i) =>
      `<rect class="sea-w${i}" x="0" y="${n(y0 + depth * i / 4)}" width="${W}" height="${n(depth / 4 + 0.6)}"/>`);

    const ticks = [];
    for (const t of TICKS) {
      const r = 1 + t / 100, tx = x(r);
      if (tx < 26 || tx > W - 26 || ticks.some((o) => Math.abs(o.tx - tx) < 68)) continue;
      ticks.push({ tx, label: t === 0 ? 'entry price' : move(r) });
      if (t === 0) ticks[0].wide = true;
    }

    const range = !m.fee ? 'With no fees, any move leaves you behind'
      : !s ? 'Fees cover any move'
      : `Ahead of holding from ${move(s.down)} to ${move(s.up)}`;

    let marker = '';
    if (m.net !== null) {
      const mx = Math.max(6, Math.min(W - 6, x(m.ratio)));
      const my = y(m.at(m.ratio));
      const under = m.net < 0;
      const end = mx > W - 130;
      const ty = under ? Math.max(y0 + 18, (y0 + my) / 2 + 5) : my - 12;
      marker = `<g class="sea-mark ${under ? 'under' : 'over'}">
        <line x1="${n(mx)}" y1="${n(y0)}" x2="${n(mx)}" y2="${n(my)}"/>
        <circle cx="${n(mx)}" cy="${n(my)}" r="6"/>
        <text x="${n(mx + (end ? -12 : 12))}" y="${n(ty)}" text-anchor="${end ? 'end' : 'start'}"
          font-size="var(--t-sm)">${pc(m.net)} ${under ? 'under' : 'ahead'}</text></g>`;
    }

    return `<svg class="sea-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img"
      aria-label="${range}. ${m.net === null ? '' : `At a price move of ${move(m.ratio)} you are ${pc(m.net)} ${
        m.net < 0 ? 'behind' : 'ahead of'} holding.`}">
      <defs><linearGradient class="sea-grad" id="${land}" x1="0" y1="0" x2="0" y2="1"><stop/><stop offset="1"/></linearGradient></defs>
      ${ticks.map((t) => `<line class="sea-grid" x1="${n(t.tx)}" y1="${top - 14}" x2="${n(t.tx)}" y2="${n(y0)}"/>`).join('')}
      ${bands.join('')}
      <path class="sea-bed" d="M0 ${n(floor)} L${line(pts)} L${W} ${n(floor)} Z"/>
      <path class="sea-ridge" d="M${line(pts)}"/>
      ${dry.length ? `<path class="sea-land" fill="url(#${land})" d="M${line(dry)} L${n(x(hi))} ${n(y0)} L${n(x(lo))} ${n(y0)} Z"/>` : ''}
      <line class="sea-surface" x1="0" y1="${n(y0)}" x2="${W}" y2="${n(y0)}"/>
      <text class="sea-hold" x="${W > 900 ? 24 : 12}" y="${n(y0 - 9)}" font-size="var(--t-2xs)">Holding</text>
      <text class="sea-range" x="${n(W / 2)}" y="${n(y(m.fee) - 44)}" text-anchor="middle"
        font-size="var(--t-sm)">${range}</text>
      ${marker}
      ${ticks.map((t) => `<text class="sea-tick" x="${n(t.tx)}" y="${H - 11}" text-anchor="middle"
        font-size="var(--t-2xs)">${t.label}</text>`).join('')}
    </svg>`;
  }

  /** Draw into an element and keep it drawn at that element's width. */
  function mount(el, m, height) {
    if (!el) return;
    el.__sea = { m, height };
    const paint = () => {
      const W = Math.round(el.clientWidth);
      if (W) el.innerHTML = draw(el.__sea.m, W, el.__sea.height(W));
    };
    paint();
    if (el.__seaWatched || typeof ResizeObserver !== 'function') return;
    el.__seaWatched = true;
    let last = el.clientWidth;
    new ResizeObserver(() => {
      if (Math.abs(el.clientWidth - last) < 1) return;
      last = el.clientWidth;
      paint();
    }).observe(el);
  }

  /* ------------------------------------------------------- in a verdict */

  /**
   * The pool's own waterline. It uses the fees of the past window rather than today's rate,
   * so the marker lands on exactly the net result Goal 3 reports for that window.
   */
  function forPool(r) {
    if (r.fees && r.fees.upperLimit) return null;     // a chart of a figure we know is too high
    const past = r.il && r.il.realised;
    if (past && past.feePct !== null) {
      return { m: model({ fee: past.feePct / 100, ratio: past.priceRatio }), days: past.windowDays, past: true };
    }
    if (r.il && r.il.feeYieldOverHold !== null) {
      return { m: model({ fee: r.il.feeYieldOverHold }), days: r.il.holdDays, past: false };
    }
    return null;
  }

  function renderPool(r) {
    const w = forPool(r);
    if (!w) return '';
    const text = w.past
      ? `Over the last ${w.days} days the price moved ${move(w.m.ratio)}. Fees paid ${pc(w.m.fee)} and
         impermanent loss took ${pc(w.m.loss)}, which left a full-range deposit
         <strong class="${w.m.net < 0 ? 'down' : 'up'}">${pc(w.m.net)} ${
           w.m.net < 0 ? 'underwater' : 'ahead of holding'}</strong>.`
      : `There is not enough price history to place this pool. At today's rate, ${w.days} days of
         fees would come to ${pc(w.m.fee)}.`;
    return `<figure class="verdict-sea"><div class="sea" id="verdictSea"></div>
      <figcaption>${text}</figcaption></figure>`;
  }

  function wirePool(r) {
    const w = forPool(r);
    if (w) mount(document.getElementById('verdictSea'), w.m, (W) => (W < 520 ? 230 : 260));
  }

  /* --------------------------------------------------- on the landing page */

  const HERO_SPAN = 3;

  function mountHero() {
    const sea = document.getElementById('heroSea');
    if (!sea) return;
    const $ = (id) => document.getElementById(id);
    const price = $('seaPrice'), apr = $('seaApr'), days = $('seaDays');
    const ratio = () => Math.pow(HERO_SPAN, price.value / 100);

    function paint(lift) {
      const fee = (apr.value / 100) * (days.value / 365);
      const m = model({ fee: fee * (lift === undefined ? 1 : lift), ratio: ratio(), span: HERO_SPAN });
      mount(sea, m, (W) => (W < 720 ? 270 : 330));
      if (lift !== undefined && lift < 1) return;

      const dir = Math.abs(m.ratio - 1) < 0.0005 ? 'The price has not moved'
        : `The price goes ${m.ratio > 1 ? 'up' : 'down'} ${move(m.ratio).replace(/^[+−]/, '')}`;
      $('seaPriceV').textContent = move(m.ratio);
      $('seaAprV').textContent = apr.value + '% a year';
      $('seaDaysV').textContent = days.value + ' days';
      $('seaReadout').innerHTML = `${dir}. In ${days.value} days fees earn ${pc(fee)} and impermanent
        loss takes ${pc(m.loss)}, so you finish <strong class="${m.net < 0 ? 'down' : 'up'}">${pc(m.net)}
        ${m.net < 0 ? 'underwater' : 'ahead of holding'}</strong>.`;
      price.setAttribute('aria-valuetext', `${move(m.ratio)}, ${pc(m.net)} ${m.net < 0 ? 'underwater' : 'ahead'}`);
      apr.setAttribute('aria-valuetext', apr.value + '% a year');
      days.setAttribute('aria-valuetext', days.value + ' days');
    }

    let rising = 0;
    const settle = () => { cancelAnimationFrame(rising); paint(); };
    [price, apr, days].forEach((el) => el.addEventListener('input', settle));

    // The chart itself is a handle for the price.
    const follow = (e) => {
      const b = sea.getBoundingClientRect();
      const v = ((e.clientX - b.left) / b.width) * 200 - 100;
      price.value = Math.max(-100, Math.min(100, v));
      settle();
    };
    sea.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      sea.setPointerCapture(e.pointerId);
      follow(e);
    });
    sea.addEventListener('pointermove', (e) => { if (sea.hasPointerCapture(e.pointerId)) follow(e); });

    paint();

    /* One piece of motion on the page, and it is the argument: fees lifting the seabed. */
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t0 = performance.now(), ms = 1100;
    const step = (t) => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      paint(1 - Math.pow(1 - k, 3));
      if (k < 1) rising = requestAnimationFrame(step);
    };
    rising = requestAnimationFrame(step);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountHero);
    else mountHero();
  }

  return { model, draw, forPool, renderPool, wirePool };
})();
