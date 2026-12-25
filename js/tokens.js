/*
 * The tokens an address holds outside its pools.
 *
 * Multicall3 answers a few hundred balanceOf questions in one eth_call and sits at the same
 * address on every chain here, so a whole wallet is about a dozen free requests. What is asked
 * for comes from data/tokens.json (see tools/token-list.mjs) plus the tokens of any pool the
 * address is in. A token on neither list is not shown, and the page says so.
 */
window.LP = window.LP || {};

LP.tokens = (function () {
  const MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
  const PER_CALL = 250;
  const MIN_DEPTH = 10000;      // dollars of liquidity, below which a price is one trade's opinion

  const NATIVE = {
    eth: { symbol: 'ETH', wrapped: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2' },
    base: { symbol: 'ETH', wrapped: '0x4200000000000000000000000000000000000006' },
    optimism: { symbol: 'ETH', wrapped: '0x4200000000000000000000000000000000000006' },
    arbitrum: { symbol: 'ETH', wrapped: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1' },
    bsc: { symbol: 'BNB', wrapped: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c' },
    polygon_pos: { symbol: 'POL', wrapped: '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270' }
  };

  const enc = () => LP.positions._enc;

  /** aggregate3([(target, allowFailure, callData)]), with failure allowed on every call. */
  function encode(calls) {
    const { padAddr, padNum } = enc();
    const items = calls.map((c) => {
      const d = c.data.slice(2);
      return padAddr(c.to) + padNum(1) + padNum(96) + padNum(d.length / 2) +
        d.padEnd(Math.ceil(d.length / 64) * 64, '0');
    });
    let at = calls.length * 32, heads = '';
    for (const it of items) { heads += padNum(at); at += it.length / 2; }
    return '0x82ad56cb' + padNum(32) + padNum(calls.length) + heads + items.join('');
  }

  /** The first word each call returned, or null where it failed or returned nothing. */
  function decode(hex, n) {
    const { word, toBig } = enc();
    const num = (i) => Number(toBig(word(hex, i)));
    if (num(1) !== n) throw new Error('The balance reader returned an unexpected answer.');
    return Array.from({ length: n }, (_, i) => {
      const p = 2 + num(2 + i) / 32;
      return num(p) === 1 && num(p + 2) >= 32 ? toBig(word(hex, p + 3)) : null;
    });
  }

  async function multicall(chain, calls) {
    const parts = [];
    for (let i = 0; i < calls.length; i += PER_CALL) parts.push(calls.slice(i, i + PER_CALL));
    const res = await LP.positions.batchCall(chain,
      parts.map((p) => ({ to: MULTICALL, data: encode(p) })), 3);
    return parts.flatMap((p, i) => {
      // One unanswered part is up to 250 tokens nobody looked at, which is not the same as none.
      if (!res[i]) throw new Error('Token balances could not be read.');
      return decode(res[i], p.length);
    });
  }

  let list = null;
  async function load() {
    if (list) return list;
    const res = await fetch('data/tokens.json');
    if (!res.ok) throw new Error('The token list could not be loaded (HTTP ' + res.status + ').');
    return (list = await res.json());
  }

  /**
   * Everything on one chain, priced, largest first.
   * @param extra [{address, symbol}] tokens to check beyond the list
   */
  async function readChain(chain, owner, extra, known) {
    const { padAddr } = enc();
    const ask = known.map(([address, symbol, decimals]) => ({ address, symbol, decimals }));
    const have = new Set(ask.map((t) => t.address));
    for (const t of extra || []) {
      const address = t.address.toLowerCase();
      if (!have.has(address)) { have.add(address); ask.push({ address, symbol: t.symbol, decimals: null }); }
    }
    const loose = ask.filter((t) => t.decimals === null);
    const got = await multicall(chain, [{ to: MULTICALL, data: '0x4d2301cc' + padAddr(owner) }]
      .concat(ask.map((t) => ({ to: t.address, data: '0x70a08231' + padAddr(owner) })))
      .concat(loose.map((t) => ({ to: t.address, data: '0x313ce567' }))));
    loose.forEach((t, i) => {
      const d = got[1 + ask.length + i];
      t.decimals = d === null || d > 36n ? null : Number(d);
    });

    const nat = NATIVE[chain];
    const rows = [{ address: null, symbol: nat.symbol, decimals: 18, raw: got[0] }]
      .concat(ask.map((t, i) => Object.assign({}, t, { raw: got[i + 1] })))
      .filter((t) => t.raw > 0n && t.decimals !== null);
    const at = (t) => t.address || nat.wrapped;

    const errors = [];
    const usd = rows.length ? await LP.positions.tokenPrices(chain, rows.map(at), errors) : {};
    return { chain, errors, tokens: rows.map((t) => {
      const amount = Number(t.raw) / Math.pow(10, t.decimals);
      const p = usd[at(t)];
      const ok = !!p && p.depth >= MIN_DEPTH;
      return { chain, address: t.address, symbol: t.symbol, amount,
        usd: ok ? p.usd : null, valueUsd: ok ? amount * p.usd : null };
    }) };
  }

  /** Every chain at once. A chain that fails is reported, not counted as empty. */
  async function scanAll(owner, positions) {
    const known = await load();
    const per = await Promise.all(LP.positions.chains().map(async (chain) => {
      const extra = (positions || []).filter((p) => p.chain === chain).flatMap((p) =>
        [{ address: p.token0, symbol: p.symbol0 }, { address: p.token1, symbol: p.symbol1 }]);
      try { return await readChain(chain, owner, extra, known.chains[chain]); }
      catch (e) { return { chain, tokens: [], errors: [e.message || String(e)] }; }
    }));
    return {
      tokens: per.flatMap((r) => r.tokens).sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0)),
      errors: per.flatMap((r) => r.errors.map((message) => ({ chain: r.chain, message }))),
      checked: Object.values(known.chains).reduce((n, l) => n + l.length, 0)
    };
  }

  return { scanAll, readChain, multicall, encode, decode, load, NATIVE, MIN_DEPTH };
})();
