/*
 * The wallet panel: what an address holds on every chain, in dollars. Its pool positions first,
 * then its other tokens, and a line for each day the page was opened.
 *
 * It needs an address, not a wallet. Connecting fills the address in; pasting one does the same
 * job and works for addresses you do not own. Either way the address is remembered in this
 * browser and read again on the next visit.
 *
 * What it finds and what it misses is stated on the panel rather than left to be discovered.
 * A position list that quietly omits something is worse than no list, because you would believe
 * it.
 */
window.LP = window.LP || {};

LP.scanui = (function () {
  const U = () => LP.util;
  const esc = (s) => LP.util.escapeHtml(s);

  const CHAIN_LABEL = {
    base: 'Base', bsc: 'BSC', eth: 'Ethereum',
    arbitrum: 'Arbitrum', optimism: 'OP Mainnet', polygon_pos: 'Polygon',
    robinhood: 'Robinhood Chain', hyperevm: 'HyperEVM', monad: 'Monad', arc: 'Arc', avax: 'Avalanche',
    plasma: 'Plasma', 'x-layer': 'X Layer', ink: 'Ink', xdai: 'Gnosis', mantle: 'Mantle', 'world-chain': 'World Chain',
    unichain: 'Unichain', berachain: 'Berachain', linea: 'Linea', celo: 'Celo', sonic: 'Sonic', zksync: 'ZKsync Era',
    soneium: 'Soneium', scroll: 'Scroll', opbnb: 'opBNB'
  };
  const label = (c) => CHAIN_LABEL[c] || c;

  const local = {
    state: 'idle',        // idle | scanning | done
    progress: '',
    result: null,
    tokens: null,         // null while they are being read
    lending: null,        // read alongside the tokens
    note: null,           // why today was not written down
    forgetting: false,
    run: 0,               // so a slow scan of one address cannot overwrite a later one
    sweep: { chain: 'base', state: 'idle', result: null, error: null }
  };

  const poolLink = (chain, address, id) => 'index.html?url=' +
    encodeURIComponent('https://www.geckoterminal.com/' + chain + '/pools/' + address) +
    (id ? '&pos=' + id : '');

  /* ------------------------------------------------------------------ render */

  function render() {
    const addr = LP.wallet.address();
    const w = LP.wallet.state();
    const busy = local.state === 'scanning';

    return `<section class="card scan">
      <h3>What this wallet holds</h3>
      <p class="muted">Reads pool positions, tokens and loans on ${LP.positions.chains().length} chains: what
      each is worth, whether a pool is still earning, and what is waiting for you.</p>

      <div class="scan-controls">
        ${LP.wallet.available() ? `<button class="btn" id="scanConnect" type="button"
          ${busy || w.connecting ? 'disabled' : ''}>Connect wallet</button>` : ''}
        <input id="scanAddr" type="text" spellcheck="false" autocomplete="off"
          placeholder="${LP.wallet.available() ? 'or paste any address' : 'Paste any wallet address'}"
          value="${esc(addr || '')}" aria-label="Wallet address">
        <button class="btn secondary" id="scanGo" type="button">Show wallet</button>
      </div>
      <p class="fineprint">Reads the address only. It never asks for a signature or a transaction.
        ${addr && !local.forgetting ? 'Remembered in this browser. <button class="linklike" id="scanForget" type="button">Forget it</button>' : ''}</p>
      ${local.forgetting ? `<div class="callout warn" role="alert"><strong>This also deletes
        ${LP.history.rows(addr).length} recorded days for this address.</strong> They are only in this
        browser and cannot be brought back.
        <p><button class="btn secondary" id="scanForgetYes" type="button">Delete them and forget it</button>
        <button class="linklike" id="scanForgetNo" type="button">Keep it</button></p></div>` : ''}

      ${w.error ? `<p class="scan-error" role="alert">${esc(w.error)}</p>` : ''}
      ${busy ? `<p class="muted scan-progress" role="status">${esc(local.progress || 'Reading the chains…')}</p>` : ''}
      ${local.state === 'done' ? renderSummary(addr) + renderResult(local.result) + renderLending() + renderTokens() +
        renderSweep() + renderLimits() : ''}
    </section>`;
  }

  /** The whole wallet in four figures, then the days before this one. */
  function renderSummary(addr) {
    const u = U(), r = local.result, t = local.tokens, l = local.lending;
    const all = r.positions, out = all.filter((p) => p.idle);
    const unpriced = all.filter((p) => !(p.valueUsd >= 0) || p.valueUsd === null).length;
    const pools = sum(all, 'valueUsd'), farm = sum(all, 'rewardsUsd');
    const fees = sum(all, 'feesUsd') + farm;
    const held = t ? sum(t.tokens, 'valueUsd') : 0;
    const accounts = l ? l.accounts : [], lent = sum(accounts, 'lentUsd'), owed = sum(accounts, 'owedUsd');
    const problems = r.errors.concat(t ? t.errors : [], l ? l.errors : []);
    const priced = t ? t.tokens.filter((x) => x.valueUsd !== null).length : 0;
    return `${renderProblems(problems)}
      <div class="metrics">
        ${metric('Everything found', t ? u.usd(pools + fees + held + lent - owed) : 'Reading…', !t ? 'tokens and loans are still being read'
          : problems.length ? 'part of it could not be read' : owed >= DUST ? 'after taking off what is owed' : 'pools, fees and tokens' + (lent >= DUST ? ', and lending' : ''))}
        ${metric('In pools', u.usd(pools), all.length + ' position' + (all.length === 1 ? '' : 's') +
          (unpriced ? ', ' + unpriced + ' without a price' : ''))}
        ${metric('Fees and rewards to collect', u.usd(fees), farm > 0 ? u.usd(farm) + ' of it farm rewards' : '')}
        ${metric('Other tokens', t ? u.usd(held) : 'Reading…', t ? priced + ' with a price' : '')}
        ${lent >= DUST || owed >= DUST ? metric('Lending', u.usd(lent - owed), u.usd(lent) + ' lent, ' + u.usd(owed) + ' owed') : ''}
        ${all.length ? metric('Not earning', out.length + ' of ' + all.length,
          out.length ? u.usd(sum(out, 'valueUsd')) + ' out of range or in a closed farm' : 'every pool is earning',
          out.length ? 'weak' : 'good') : ''}
      </div>
      ${t ? LP.history.render(addr, local.note) : ''}`;
  }

  /** One row per protocol and chain, since that is what one liquidation takes from. */
  function renderLending() {
    const l = local.lending, u = U();
    if (!l) return '';
    const main = l.accounts.filter((a) => a.lentUsd >= DUST || a.owedUsd >= DUST);
    if (!main.length) return '';
    const names = (list) => list.filter((x) => x.valueUsd === null || x.valueUsd >= DUST).map((x) =>
      (x.amount >= 1000 ? u.int(x.amount) : u.price(x.amount)) + ' ' + esc(x.symbol)).join(', ');
    return `<h4>Lending</h4>
      <div class="pf-list">${main.map((a) => {
        const owes = a.owedUsd >= DUST, near = owes && a.cushion < NEAR;
        return `<div class="pf-row ${near ? 'urgent' : ''}"><div class="pf-main">
          <div class="pf-name"><strong>${esc(a.name)}</strong><span class="pf-tags">
            <span class="tag">${esc(label(a.chain))}</span>
            ${near ? '<span class="pill weak">close to liquidation</span>' : owes ? '' : '<span class="pill good">earning</span>'}</span></div>
          <div class="pf-numbers">
            ${a.lentUsd >= DUST ? `<span><em>lent</em> ${u.usd(a.lentUsd)}: ${names(a.lent)}</span>` : ''}
            ${owes ? `<span><em>owed</em> <b class="down">${u.usd(a.owedUsd)}</b>: ${names(a.owed)}</span>` : ''}</div>
          ${!owes ? '' : `<p class="muted">${a.cushion > 0 ? `The collateral can fall ${u.pct(a.cushion, a.cushion < NEAR ? 1 : 0)}
            against the debt before it can be liquidated.` : 'This loan can be liquidated now.'}</p>`}
        </div><div class="pf-net"><span>${u.usd(a.netUsd)}</span></div></div>`;
      }).join('')}</div>`;
  }

  function renderTokens() {
    const t = local.tokens, u = U();
    if (!t) return '<h4>Tokens</h4><p class="muted" role="status">Reading token balances…</p>';
    const main = t.tokens.filter((x) => x.valueUsd >= DUST);
    const dust = t.tokens.filter((x) => x.valueUsd !== null && x.valueUsd < DUST);
    const none = t.tokens.filter((x) => x.valueUsd === null);
    const table = (list) => `<div class="table-scroll"><table><thead><tr><th>Token</th><th>Chain</th>
      <th class="num">Amount</th><th class="num">Price</th><th class="num">Value</th></tr></thead><tbody>
      ${list.map((x) => `<tr><td><strong>${esc(x.symbol || '')}</strong></td><td>${esc(label(x.chain))}</td>
        <td class="num">${x.amount >= 1000 ? u.int(x.amount) : u.price(x.amount)}</td><td class="num">${x.usd === null ? 'No price' : '$' + u.price(x.usd)}</td>
        <td class="num">${x.valueUsd === null ? '' : u.usd(x.valueUsd)}</td></tr>`).join('')}</tbody></table></div>`;
    return `<h4>Tokens</h4>
      ${main.length ? table(main) : `<p class="muted">None worth ${u.usd(DUST)} or more among the
        ${u.int(t.checked)} tokens checked.</p>`}
      ${dust.length ? `<details><summary>${dust.length} under ${u.usd(DUST)}</summary>${table(dust)}</details>` : ''}
      ${none.length ? `<details><summary>${none.length} without a price</summary>
        <p class="muted">No market with at least ${u.usd(LP.tokens.MIN_DEPTH)} in it, so any price would be a guess.
        These are not in the total.</p>${table(none)}</details>` : ''}`;
  }

  const sum = (list, k) => list.reduce((a, p) => a + (p[k] || 0), 0);
  const DUST = 1;       // dollars
  const NEAR = 10;      // percent the collateral can still fall

  /** Uniswap v4 says how many positions an address has, never which. */
  function renderUntraced(r) {
    const list = r.untraced || [];
    if (!list.length) return '';
    return `<div class="callout warn"><strong>Some Uniswap v4 positions could not be traced.</strong>
      ${list.map((x) => U().int(x.missing) + ' of ' + U().int(x.total) + ' on ' + esc(label(x.chain))).join('; ')}.
      Uniswap v4 says how many an address has, but not which, so they are searched for in old blocks. They
      may be closed, or were sent here by another address. Press Show wallet again to search further.</div>`;
  }

  function renderResult(r) {
    const u = U();
    if (!r.positions.length) {
      return `<h4>Pools</h4><p class="muted">No open positions found on any of the ${LP.positions.chains().length} chains. What this cannot see is listed at the end.</p>${renderUntraced(r)}`;
    }

    // Money that is earning nothing first.
    const all = r.positions.slice().sort((a, b) => (a.idle ? 0 : 1) - (b.idle ? 0 : 1) || (b.valueUsd || 0) - (a.valueUsd || 0));
    const dust = all.filter((p) => p.valueUsd !== null && p.valueUsd < DUST && !(p.feesUsd >= DUST) && !(p.rewardsUsd >= DUST));
    const main = all.filter((p) => !dust.includes(p));

    return `
      <h4>Pools</h4>
      <div class="pf-list">${main.map(renderRow).join('')}</div>
      ${dust.length ? `<details class="scan-dust"><summary>${dust.length} under ${u.usd(DUST)}</summary>
        <div class="pf-list">${dust.map(renderRow).join('')}</div></details>` : ''}
      ${r.truncated.length ? `<div class="callout warn"><strong>Only the newest
        ${LP.positions.MAX_NFTS} positions were read.</strong>
        ${r.truncated.map((t) => esc(t.dex) + ' on ' + esc(label(t.chain)) + ' reports ' + u.int(t.total)).join('; ')}.
        That many usually means a protocol or a vault rather than a wallet.</div>` : ''}${renderUntraced(r)}`;
  }

  /** A chain that failed is not a chain with nothing on it. */
  function renderProblems(errors) {
    if (!errors.length) return '';
    const by = {};
    // One unreachable node fails every question put to it. Give the reason once, not each question.
    errors.forEach((e) => { (by[e.chain] = by[e.chain] || []).push(e.message.replace(/^.* could not be read: /, '')); });
    return `<div class="callout warn" role="alert"><strong>This list may be incomplete.</strong>
      ${Object.keys(by).map((c) => esc(label(c)) + ': ' + esc([...new Set(by[c])].join(' '))).join('<br>')}
      <br>Wait a minute and press Show wallet again.</div>`;
  }

  /*
   * The chain orders a pair by address, which half the time quotes dollars in ether. Turn it
   * round when that puts the dollar, or failing that the chain's own coin, second.
   */
  const rank = (s) => /^(USD|DAI|FDUSD|FRAX|EURC|crvUSD|GHO)|USD[TC0]?$/i.test(s || '') ? 2
    : /^(W?(ETH|BNB|POL|MATIC|HYPE|MON|AVAX|XPL|OKB|XDAI|MNT|BERA)|WS|CELO)$/i.test(s || '') ? 1 : 0;

  function facing(p) {
    if (rank(p.symbol0) <= rank(p.symbol1)) {
      return { a: p.symbol0, b: p.symbol1, lo: p.lo, hi: p.hi, now: p.price };
    }
    return { a: p.symbol1, b: p.symbol0, lo: 1 / p.hi, hi: 1 / p.lo, now: 1 / p.price };
  }

  function renderRow(p) {
    const u = U();
    const f = facing(p);
    const known = p.lo > 0;
    // A range can be that wide and still start at the price, so it has to be in range as well.
    const full = known && f.hi / f.lo > 1e6 && p.inRange;
    const vs = LP.history.versus(LP.wallet.address(), p, local.result.at);
    return `
      <div class="pf-row ${p.idle ? 'urgent' : ''}">
        <div class="pf-main">
          <div class="pf-name">
            <strong>${esc(f.a || '')} / ${esc(f.b || '')}</strong>
            <span class="pf-tags">
              <span class="tag">${esc(label(p.chain))}</span>
              <span class="tag">${esc(p.dex)}${p.feeTier === null ? '' : ' ' + u.fee(p.feeTier)}</span>
              ${p.hook ? '<span class="tag">hook</span>' : ''}
              ${p.staked ? '<span class="tag">staked</span>' : ''}
              ${!known ? '' : p.staked && p.closed ? '<span class="pill weak">farm closed</span>' : p.inRange ? '<span class="pill good">earning</span>'
                : '<span class="pill weak">out of range</span>'}
            </span>
          </div>
          ${!known ? '<p class="muted">Its pool could not be read, so there is no value or range to show.</p>'
            : (full ? '' : renderBar(f, p.inRange)) + `<div class="pf-numbers">
            <span>${full ? 'covers the full range' : '<em>range</em> ' + u.price(f.lo) + ' to ' + u.price(f.hi)}</span>
            <span><em>now</em> ${u.price(f.now)} ${esc(f.b || '')}</span>
            ${p.feesUsd >= 0.01 ? '<span><em>fees to collect</em> <b class="up">' + u.usd(p.feesUsd) + '</b></span>' : ''}
            ${p.rewards > 0 ? '<span><em>rewards to collect</em> <b class="up">' + (p.rewardsUsd === null ? '' : u.usd(p.rewardsUsd) + ' ') +
              '</b>' + u.price(p.rewards) + ' ' + esc(p.reward.symbol) + '</span>' : ''}
            ${vs ? '<span><em>against holding since ' + new Date(vs.since).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) +
              '</em> <b class="' + (vs.pct < 0 ? 'down' : 'up') + '">' + u.signedPct(vs.pct, 2) + '</b></span>' : ''}
          </div>`}
          ${p.hook ? `<p class="muted">This pool runs its creator's own code on every trade, called a hook. It can
            change the fee, or keep part of what is shown here.</p>` : ''}
          ${p.staked && p.closed ? `<p class="muted">This farm stopped paying on ${day(p.closed)}, when ${esc(p.dex)} became
            Aero, and a staked position is not paid the swap fees either. Unstaked, it would earn them while the price is in its range.</p>` : ''}
        </div>
        <div class="pf-net">
          <span>${p.valueUsd >= 0 && p.valueUsd !== null ? u.usd(p.valueUsd) : 'No price'}</span>
          ${p.pool ? `<a href="${poolLink(p.chain, p.pool, p.tokenId)}"
            aria-label="Analyse ${esc(f.a || '')} / ${esc(f.b || '')} on ${esc(label(p.chain))}">Analyse with my numbers</a>` : ''}
        </div>
      </div>`;
  }

  const day = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  /** Where the price sits in the range. The range is the middle half, so outside is visible. */
  function renderBar(f, inRange) {
    const t = Math.log(f.now / f.lo) / Math.log(f.hi / f.lo);
    const x = Math.max(1, Math.min(99, 25 + t * 50));
    return `<div class="rng" aria-hidden="true"><i></i><b class="${inRange ? '' : 'out'}" style="left:${x.toFixed(1)}%"></b></div>`;
  }

  function renderSweep() {
    const s = local.sweep, u = U(), r = s.result;
    return `<details class="scan-sweep" ${s.state === 'idle' ? '' : 'open'}>
      <summary>Also look for simple LP tokens (Uniswap v2 style)</summary>
      <p class="muted">There is no list of which of these an address holds, so this checks the
        busiest pools on one chain, one by one.</p>
      <div class="scan-controls">
        <select id="sweepChain" aria-label="Chain">${LP.positions.chains().map((c) =>
          `<option value="${c}"${c === s.chain ? ' selected' : ''}>${esc(label(c))}</option>`).join('')}</select>
        <button class="btn secondary" id="sweepGo" type="button" ${s.state === 'busy' ? 'disabled' : ''}>
          ${s.state === 'busy' ? 'Checking…' : 'Check this chain'}</button>
      </div>
      ${s.error ? `<p class="scan-error" role="alert">${esc(s.error)}</p>` : ''}
      ${s.state === 'done' && r ? (r.found.length
        ? `<div class="pf-list">${r.found.map((p) => `<div class="pf-row"><div class="pf-main">
            <div class="pf-name"><strong>${esc(p.symbol || p.pool)}</strong>
            <span class="pf-tags"><span class="tag">${esc(label(p.chain))}</span></span></div></div>
            <div class="pf-net"><span>${p.valueUsd === null ? 'No price' : u.usd(p.valueUsd)}</span>
            <a href="${poolLink(p.chain, p.pool)}">Analyse</a></div></div>`).join('')}</div>`
        : `<p class="muted">None in the ${r.checked} pools checked on ${esc(label(s.chain))}.</p>`) : ''}
    </details>`;
  }

  function dexes() {
    const names = [...new Set(Object.values(LP.positions.MANAGERS).flat().map((m) => m.name))];
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }

  /** Said plainly, because an incomplete list you believe is worse than no list. */
  function renderLimits() {
    return `<p class="fineprint"><strong>What this cannot see.</strong> Uniswap v4 positions on
      Avalanche, where no free node can search for them. Anything inside a vault or auto-compounder. Any DEX other
      than Uniswap v4, ${dexes()}, and only the concentrated pools of those.
      Farms other than those of Aero, Aerodrome and Velodrome, and of PancakeSwap on Ethereum, Base, BSC and Arbitrum. A farm opened in the last week. Lending outside the
      main markets of Aave v3, Venus and Moonwell, which leaves out Morpho, Compound and Venus's
      isolated pools. Coins staked with a validator or locked for votes. Tokens that are not on the public
      Uniswap, PancakeSwap or CoinGecko lists and not in one of your pools, which also keeps scam airdrops
      out. Balances come from public nodes, which see the address; prices come from
      DexScreener and DefiLlama, which see only the tokens.</p>`;
  }

  function metric(name, value, sub, cls) {
    return `<div class="metric ${cls || ''}">
      <span class="m-label">${name}</span>
      <span class="m-value">${value}</span>
      ${sub ? '<span class="m-sub">' + sub + '</span>' : ''}
    </div>`;
  }

  /* ------------------------------------------------------------------ wiring */

  let onChange = () => {};

  async function go() {
    const field = document.getElementById('scanAddr');
    const typed = field ? field.value.trim() : '';
    const addr = typed ? LP.wallet.setAddress(typed) : LP.wallet.address();
    if (!addr) { onChange(); return; }
    if (field) field.defaultValue = field.value;    // used, so no longer something to protect

    const run = ++local.run;
    local.state = 'scanning';
    local.progress = '';
    local.tokens = null;
    local.lending = null;
    local.note = null;
    local.forgetting = false;
    local.sweep = { chain: local.sweep.chain, state: 'idle', result: null, error: null };
    onChange();

    const result = await LP.positions.scanAll(addr, (m) => {
      if (run !== local.run) return;
      local.progress = m;
      const el = document.querySelector('.scan-progress');
      if (el) el.textContent = m;        // update in place; a full redraw would steal focus
    });
    if (run !== local.run) return;
    local.result = result;
    local.state = 'done';
    LP.wallet.rememberPositions(result);
    onChange();

    // After the pools, not beside them: both ask the same public nodes, which count requests.
    const failed = (what, e) => [{ chain: what, message: e.message || String(e) }];
    const [tokens, lending] = await Promise.all([
      LP.tokens.scanAll(addr, result.positions).catch((e) => ({ tokens: [], checked: 0, errors: failed('Tokens', e) })),
      LP.lending.scanAll(addr).catch((e) => ({ accounts: [], receipts: new Set(), errors: failed('Lending', e) }))
    ]);
    if (run !== local.run) return;
    // A pool can hold a lending receipt, which puts that token on the list of things to check.
    tokens.tokens = tokens.tokens.filter((t) => !lending.receipts.has(t.chain + ':' + t.address));
    Object.assign(local, { tokens, lending });
    const whole = !result.errors.length && !tokens.errors.length && !lending.errors.length && result.positions.every((p) => p.price > 0);
    if (!whole) local.note = 'This reading was not written down, because part of the wallet could not be read.';
    LP.history.record(addr, whole ? { pools: sum(result.positions, 'valueUsd'),
      fees: sum(result.positions, 'feesUsd') + sum(result.positions, 'rewardsUsd'), tokens: sum(tokens.tokens, 'valueUsd'),
      lending: sum(lending.accounts, 'netUsd'), chains: LP.positions.chains().length + (LP.v4 ? ' and v4' : '') } : null,
      result.positions, result.at);
    onChange();
  }

  function forget() {
    LP.history.clear(LP.wallet.address());
    LP.v4.forget(LP.wallet.address());
    LP.wallet.forget();
    local.run++;
    Object.assign(local, { state: 'idle', result: null, tokens: null, lending: null, note: null, forgetting: false });
    onChange();
  }

  function download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([LP.history.csv(LP.wallet.address())], { type: 'text/csv' }));
    a.download = 'pool-lens-history-' + LP.history.dayOf(Date.now()) + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function sweep() {
    const s = local.sweep, run = local.run;
    Object.assign(s, { state: 'busy', error: null, result: null });
    onChange();
    const errors = [];
    try { s.result = await LP.positions.scanLpTokens(s.chain, LP.wallet.address(), null, errors); }
    catch (e) { errors.push(e.message || String(e)); }
    if (run !== local.run) return;
    s.error = errors.join(' ') || null;
    s.state = 'done';
    onChange();
  }

  function mount(rerender) {
    /*
     * Redrawing replaces the control that was just used, which drops a keyboard user back at the
     * top of the page. Its replacement takes the focus back, once it is no longer disabled.
     */
    let held = null;
    onChange = () => {
      const now = document.activeElement;
      if (now && now.id && now.closest('.scan')) held = now.id;
      else if (now && now !== document.body) held = null;      // they moved on: leave them there
      // Whatever was unfolded stays unfolded when the tokens arrive under it.
      const open = [...document.querySelectorAll('.scan details[open] > summary')].map((s) => s.textContent);
      // The remembered wallet is still being read when someone pastes another: keep what they typed.
      const was = document.getElementById('scanAddr');
      const typed = was && was.value !== was.defaultValue ? was.value : null;
      if (rerender) rerender();
      const field = document.getElementById('scanAddr');
      if (field && typed !== null) field.value = typed;
      document.querySelectorAll('.scan details > summary').forEach((s) => {
        if (open.includes(s.textContent)) s.parentElement.open = true;
      });
      LP.history.draw(LP.wallet.address());
      const el = held && document.getElementById(held);
      if (el && !el.disabled) { el.focus({ preventScroll: true }); held = null; }
    };
    document.addEventListener('click', async (ev) => {
      const id = ev.target.id;
      if (id === 'scanGo') await go();
      if (id === 'sweepGo') await sweep();
      if (id === 'scanForget') {
        // One day can be read again tomorrow. More than that is a record nobody can rebuild.
        if (LP.history.rows(LP.wallet.address()).length > 1) { local.forgetting = true; onChange(); } else forget();
      }
      if (id === 'scanForgetYes') forget();
      if (id === 'scanForgetNo') { local.forgetting = false; onChange(); }
      if (id === 'histCsv') download();
      if (id === 'scanConnect') {
        const a = await LP.wallet.connect();
        const f = document.getElementById('scanAddr');
        if (a && f) f.value = a;
        if (a) await go(); else onChange();
      }
    });
    document.addEventListener('change', (ev) => {
      if (ev.target.id === 'sweepChain') {
        Object.assign(local.sweep, { chain: ev.target.value, state: 'open', result: null, error: null });
        onChange();
      }
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && ev.target.id === 'scanAddr') { ev.preventDefault(); go(); }
    });
    // Someone who has been here before should not have to ask twice.
    if (LP.wallet.restore()) go();
  }

  return { render, mount, go, facing, state: () => local };
})();
