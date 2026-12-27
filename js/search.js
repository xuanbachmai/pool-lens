/*
 * The search box on the Explore page: names answer as you type, live pools a moment later.
 *
 * The query lives in the address bar (#s=…), so a search can be bookmarked, sent to someone, and
 * left with the Back button.
 */
window.LP = window.LP || {};

LP.search = (function () {
  const $ = (id) => document.getElementById(id);
  const U = () => LP.util;
  const esc = (s) => LP.util.escapeHtml(s);
  const SHORT = { protocols: 8, chains: 4, tokens: 6, pools: 15 };

  const state = { q: '', wide: false, run: 0, names: null, live: null, busy: false, error: null, all: {} };

  const words = (id) => id.replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  const chainName = (network) => LP.llama.llamaNames(network)[0] || words(network);
  const brief = (a) => (a.length > 14 ? a.slice(0, 6) + '…' + a.slice(-4) : a);
  const outside = 'target="_blank" rel="noopener"';

  /** How many pools the screener has for each protocol and chain, once its data has arrived. */
  let counted = null;
  function counts() {
    if (counted || LP.llama.ageSeconds() === null) return counted || { project: {}, chain: {} };
    const project = {}, chain = {};
    for (const p of LP.llama.rows()) {
      project[p.project] = (project[p.project] || 0) + 1;
      chain[p.chain] = (chain[p.chain] || 0) + 1;
    }
    return (counted = { project, chain });
  }

  /* ------------------------------------------------------------------ render */

  function section(key, title, list, head, row, note) {
    if (!list.length) return '';
    const shown = state.all[key] ? list.slice(0, 100) : list.slice(0, SHORT[key]);
    return `<section class="card">
      <h3>${title}</h3>
      ${note ? `<p class="muted">${note}</p>` : ''}
      <div class="table-scroll"><table><thead><tr>${head.map(([h, n]) => `<th${n ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead>
      <tbody>${shown.map(row).join('')}</tbody></table></div>
      ${list.length > shown.length && !state.all[key] ? `<p><button class="linklike" type="button" data-all="${key}">Show
        ${list.length > 100 ? 'the first 100 of ' + U().int(list.length) : 'all ' + list.length}</button></p>` : ''}
    </section>`;
  }

  const change = (v) => (v === null ? '' : `<span class="${v < 0 ? 'down' : 'up'}">${U().signedPct(v, 1)}</span>`);
  const money = (v) => (v > 0 ? U().usd(v) : 'None');
  const held = (p) => money(p.liquidity) + (p.hollow ? '<div class="ex-big down">hardly traded, may not be real</div>' : '');

  function render() {
    const host = $('mkResults'), browse = $('exBrowse');
    host.classList.toggle('hidden', !state.q);
    browse.classList.toggle('hidden', !!state.q);
    if (!state.q) { host.innerHTML = ''; return; }
    const u = U(), n = counts(), names = state.names || { protocols: [], chains: [] }, live = state.live;
    const as = names.asOf ? new Date(names.asOf + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }) : '';
    const total = names.protocols.length + names.chains.length + (live ? live.pools.length : 0);

    host.innerHTML = `
      <p class="muted" role="status">${state.busy ? 'Looking for tokens and pools…'
        : !total ? `Nothing found for “${esc(state.q)}”. Try a shorter name, a symbol or a contract address.`
        : state.wide ? 'Tokens and pools from DexScreener and GeckoTerminal.'
        : 'Press Search to look on more networks.'}</p>
      ${state.error ? `<div class="callout warn" role="alert"><strong>These results may be incomplete.</strong> ${esc(state.error)}</div>` : ''}
      ${section('chains', 'Chains', names.chains, [['Chain'], ['Value held', 1], ['Pools in the screener', 1]], (c) => `<tr>
        <td><strong><a href="https://defillama.com/chain/${encodeURIComponent(c.name)}" ${outside}>${esc(c.name)}</a></strong></td>
        <td class="num">${money(c.tvl)}</td>
        <td class="num">${n.chain[c.name] ? `<a href="farm.html#ch=${encodeURIComponent(c.name)}">${u.int(n.chain[c.name])}</a>` : 'None'}</td></tr>`)}
      ${section('protocols', 'Protocols', names.protocols, [['Protocol'], ['What it is'], ['Chains'], ['Value held', 1], ['Pools in the screener', 1]], (p) => `<tr>
        <td><strong><a href="https://defillama.com/protocol/${encodeURIComponent(p.slug)}" ${outside}>${esc(p.name)}</a></strong></td>
        <td>${esc(p.category)}</td>
        <td>${esc(p.chains.slice(0, 3).join(', '))}${p.chains.length > 3 ? ' and ' + (p.chains.length - 3) + ' more' : ''}</td>
        <td class="num">${money(p.tvl)}</td>
        <td class="num">${n.project[p.slug] ? `<a href="farm.html#q=${encodeURIComponent(p.slug)}">${u.int(n.project[p.slug])}</a>` : 'None'}</td></tr>`,
        as ? `Value held as of ${as}, from DefiLlama.` : '')}
      ${live ? section('tokens', 'Tokens', live.tokens, [['Token'], ['Chain'], ['Address'], ['Price', 1], ['24 hours', 1], ['In pools', 1], ['Traded, 24 hours', 1]], (t) => `<tr>
        <td><strong><a href="#s=${encodeURIComponent(t.address)}">${esc(t.symbol || '')}</a></strong>${t.listed ? ' <span class="pill good">listed</span>' : ''}${t.name && t.name !== t.symbol ? `<div class="ex-big">${esc(t.name)}</div>` : ''}</td>
        <td>${esc(chainName(t.network))}</td><td title="${esc(t.address)}">${esc(brief(t.address))}</td>
        <td class="num">${t.priceUsd === null ? '' : '$' + u.price(t.priceUsd)}</td><td class="num">${change(t.change)}</td>
        <td class="num">${held(t)}</td><td class="num">${money(t.volume)}</td></tr>`,
        'Anyone can give a token any name, so check the address before you buy. Listed means it is on the public token list of Uniswap, PancakeSwap or CoinGecko. Real tokens can be missing from those, mostly on Solana and other chains the wallet page does not read.') : ''}
      ${live ? section('pools', 'Pools', live.pools, [['Pool'], ['Chain'], ['Exchange'], ['In the pool', 1], ['Traded, 24 hours', 1], ['']], (p) => `<tr>
        <td><strong>${esc(p.base.symbol || '')} / ${esc(p.quote.symbol || '')}</strong></td>
        <td>${esc(chainName(p.network))}</td><td>${esc(words(String(p.dex || '')))} ${esc(p.label)}</td>
        <td class="num">${held(p)}</td><td class="num">${money(p.volume)}</td>
        <td><a href="index.html?url=${encodeURIComponent(p.url)}" aria-label="Analyse ${esc(p.base.symbol || '')} / ${esc(p.quote.symbol || '')} on ${esc(chainName(p.network))}">Analyse</a></td></tr>`) : ''}`;
  }

  /* ------------------------------------------------------------------ wiring */

  async function go(query, wide) {
    const q = query.trim(), run = ++state.run;
    const same = q === state.q;
    Object.assign(state, { q, wide, error: null, busy: !!q, names: same ? state.names : null, live: same ? state.live : null });
    if (!same) state.all = {};
    if (!q) { render(); return; }
    const errors = [];
    try {
      const { asOf } = await LP.market.load();
      if (run !== state.run) return;
      state.names = Object.assign({ asOf }, LP.market.find(q));
    } catch (e) { errors.push(e.message || String(e)); }
    if (run !== state.run) return;
    render();
    const live = await LP.market.pools(q, wide);
    if (run !== state.run) return;
    if (live.problems.length) errors.push(live.problems.join(' and ') + ' did not answer. Wait a minute and search again.');
    Object.assign(state, { live, busy: false, error: errors.join(' ') || null });
    render();
  }

  const wanted = () => new URLSearchParams(location.hash.replace(/^#/, '')).get('s') || '';

  function init() {
    const field = $('mkQ');
    let timer = null;
    field.addEventListener('input', () => {
      clearTimeout(timer);
      const q = field.value.trim();
      if (/^https?:/i.test(q)) return;            // a link is for the analyser, once they press Search
      timer = setTimeout(() => {
        history.replaceState(null, '', q ? '#s=' + encodeURIComponent(q) : location.pathname);
        go(q.length > 1 ? q : '', false);
      }, 350);
    });
    $('mkForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      clearTimeout(timer);
      const q = field.value.trim();
      if (/^https?:/i.test(q)) { location.href = 'index.html?url=' + encodeURIComponent(q); return; }
      if (wanted() === q) go(q, true); else location.hash = q ? 's=' + encodeURIComponent(q) : '';
    });
    window.addEventListener('hashchange', () => {
      const q = wanted();
      if (q === state.q) return;
      field.value = q;
      go(q, true);
      window.scrollTo({ top: 0 });
    });
    $('mkResults').addEventListener('click', (ev) => {
      const key = ev.target.dataset.all;
      if (key) { state.all[key] = true; render(); }
    });
    if (wanted()) { field.value = wanted(); go(wanted(), true); }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  return { go, render, active: () => !!wanted(), _state: () => state };
})();
