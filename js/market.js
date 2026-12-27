/*
 * Search across protocols, chains, tokens and pools.
 *
 * Protocols and chains come from data/market.json (see tools/market.mjs), so they answer as you
 * type. Tokens and pools are asked for live: DexScreener on every search, and GeckoTerminal only
 * when somebody presses Search, because it allows a handful of requests before it refuses.
 *
 * Anyone can create a token called USDC. Results are ranked by the smaller of what is in a pool
 * and what trades through it, since either one alone is cheap to fake.
 */
window.LP = window.LP || {};

LP.market = (function () {
  const num = (v) => LP.util.num(v);

  let index = null;
  async function load() {
    if (index) return index;
    const res = await fetch('data/market.json');
    if (!res.ok) throw new Error('The list of protocols could not be loaded (HTTP ' + res.status + ').');
    const d = await res.json();
    index = {
      asOf: d.asOf,
      chains: d.chains.map(([name, tvl, coin]) => ({ name, tvl, coin })),
      protocols: d.protocols.map(([name, cat, tvl, on, slug]) => ({ name, tvl, category: d.categories[cat],
        chains: on.map((i) => d.chains[i][0]), slug: slug || name.toLowerCase().replace(/ /g, '-') }))
    };
    return index;
  }

  const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  /** How well a name answers a query: 4 the same, 3 starts with it, 2 a word does, 1 contains it. */
  function rate(name, q) {
    const n = plain(name);
    if (!q || !n) return 0;
    if (n === q || n.replace(/ /g, '') === q.replace(/ /g, '')) return 4;
    if (n.startsWith(q)) return 3;
    if ((' ' + n).includes(' ' + q)) return 2;
    return q.length > 2 && n.includes(q) ? 1 : 0;
  }

  const best = (list, score) => list.map((x) => [score(x), x]).filter(([s]) => s > 0)
    .sort((a, b) => b[0] - a[0] || b[1].tvl - a[1].tvl).map(([, x]) => x);

  /** Protocols and chains by name; a category name ("lending") lists its protocols after those. */
  function find(query) {
    const q = plain(query);
    return {
      protocols: best(index.protocols, (p) => rate(p.name, q) || (rate(p.category, q) >= 3 ? 0.5 : 0)),
      chains: best(index.chains, (c) => rate(c.name, q) || (c.coin && plain(c.coin) === q ? 1 : 0))
    };
  }

  /*
   * Ten million dollars that turns over less than a fiftieth of a percent a day is usually not
   * there: the pool holds a token its maker priced. A copy of PENDLE on Solana reported $2.1bn
   * against $108K of trades the day this was written.
   */
  const hollow = (p) => p.liquidity > 1e7 && (p.volume || 0) < p.liquidity * 0.0002;
  /*
   * Both figures can be faked at once by somebody trading with themselves: a copy of MORPHO claimed
   * $410m and a million a day, twice what the real one trades. So a token on a public list counts
   * for a hundred times its size. That is not a rule, because plenty of real tokens are on none.
   */
  const LISTED = 100;
  const real = (p) => (p.hollow ? 0 : Math.min(p.liquidity || 0, p.volume || 0) * (p.listed ? LISTED : 1));

  let listed = null;
  /** The tokens on the public lists, by chain. Without them the order is only less careful. */
  async function lists() {
    if (listed) return listed;
    try {
      const res = await fetch('data/tokens.json');
      const { chains, own } = await res.json();
      listed = new Set(Object.entries(chains).flatMap(([c, l]) => l.map((t) => c + ':' + t[0]))
        .concat(Object.entries(own || {}).map(([c, a]) => c + ':' + a)));
    } catch (e) { return new Set(); }
    return listed;
  }
  const network = (id) => (Object.prototype.hasOwnProperty.call(LP.parse.CHAINS, id) ? LP.parse.CHAINS[id] : id);

  const fromDs = (p) => ({ network: network(p.chainId), address: LP.parse.exactly(p.pairAddress || ''), url: p.url,
    base: p.baseToken || {}, quote: p.quoteToken || {}, dex: p.dexId, label: (p.labels || []).join(' '),
    priceUsd: num(p.priceUsd), change: num((p.priceChange || {}).h24),
    liquidity: num((p.liquidity || {}).usd), volume: num((p.volume || {}).h24) });

  function fromGt(rec) {
    const p = LP.api.shapeGtPool(rec);
    // Token ids are the network, an underscore and the address, like pool ids.
    const token = (id, symbol) => ({ symbol, address: String(id || '').slice(p.network.length + 1) });
    return { network: p.network, address: p.address, dex: p.dexId, label: '',
      url: 'https://www.geckoterminal.com/' + encodeURIComponent(p.network) + '/pools/' + encodeURIComponent(p.address),
      base: token(p.baseTokenId, p.baseSymbol), quote: token(p.quoteTokenId, (p.quoteSymbol || '').replace(/ [\d.]+%$/, '')),
      priceUsd: p.basePriceUsd, change: p.priceChange.h24, liquidity: p.tvlUsd, volume: p.volume.h24 };
  }

  /**
   * Pools and the tokens in them.
   * @param wide also ask GeckoTerminal, which covers more networks and tires quickly
   */
  async function pools(query, wide) {
    const problems = [];
    const ask = (name, p) => p.catch(() => { problems.push(name); return null; });
    const [ds, gt, on] = await Promise.all([ask('DexScreener', LP.api.dsSearch(query)),
      wide ? ask('GeckoTerminal', LP.api.gtSearch(query)) : null, lists()]);
    const vouched = (p, t) => on.has(p.network + ':' + String(t.address || '').toLowerCase());
    const seen = new Map();
    for (const p of ((ds && ds.pairs) || []).map(fromDs).concat(((gt && gt.data) || []).map(fromGt))) {
      const key = p.network + ':' + p.address;
      if (p.address && !seen.has(key)) seen.set(key, p);
    }
    const list = [...seen.values()].map((p) => Object.assign(p, { hollow: hollow(p),
      listed: vouched(p, p.base) && vouched(p, p.quote) })).sort((a, b) => a.hollow - b.hollow ||
      real(b) - real(a) || (b.liquidity || 0) - (a.liquidity || 0));
    return { pools: list, tokens: tokens(list, query, vouched), problems };
  }

  /** The tokens a query names, from the pools that trade them. One row per token per chain. */
  function tokens(list, query, vouched = () => false) {
    const q = plain(query), raw = String(query).trim().toLowerCase();
    const by = new Map();
    for (const p of list) {
      for (const [t, main] of [[p.base, true], [p.quote, false]]) {
        if (!t.address) continue;
        const score = t.address.toLowerCase() === raw ? 5 : Math.max(rate(t.symbol, q), rate(t.name, q));
        if (score < 3) continue;
        const key = p.network + ':' + t.address.toLowerCase();
        const row = by.get(key) || { network: p.network, address: t.address, symbol: t.symbol, name: null, priceUsd: null,
          change: null, liquidity: 0, volume: 0, pools: 0, score, hollow: true, listed: vouched(p, t) };
        row.name = row.name || t.name || null;
        // The first pool here is the busiest, and only the base token's price is quoted.
        if (main && row.priceUsd === null) { row.priceUsd = p.priceUsd; row.change = p.change; }
        // One hollow pool should not lend its figure to a token with real ones.
        if (row.hollow && !p.hollow) { row.hollow = false; row.liquidity = 0; }
        if (p.hollow === row.hollow) row.liquidity += p.liquidity || 0;
        row.volume += p.volume || 0;
        row.pools++;
        by.set(key, row);
      }
    }
    return [...by.values()].sort((a, b) => a.hollow - b.hollow || (b.score >= 4) - (a.score >= 4) || real(b) - real(a));
  }

  return { load, find, pools, tokens, rate, fromDs, fromGt };
})();
