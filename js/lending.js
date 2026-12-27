/*
 * What an address has lent and borrowed on Aave v3, Venus and Moonwell.
 *
 * A lender holds a receipt token and a borrower holds a debt, and a list of wallet tokens shows
 * neither. The debt matters most: borrowed coins sit in the wallet looking like the owner's, so
 * a total that leaves the debt out is too high by all of it.
 *
 * Which markets exist comes from data/lending.json (see tools/lending.mjs). Balances, prices and
 * how close a loan is to liquidation come from the protocol's own contracts, because its price is
 * the one that decides when it sells somebody's collateral.
 */
window.LP = window.LP || {};

LP.lending = (function () {
  const SEL = {
    balanceOf: '0x70a08231', price: '0xb3596f07', account: '0xbf92857c',            // Aave
    borrowed: '0x95dd9193', rate: '0x182df0f5', underlyingPrice: '0xfc57d4df',      // Venus, Moonwell
    liquidity: '0x5ec88c79', vai: '0x78c2f922'
  };

  let list = null;
  async function load() {
    if (list) return list;
    const res = await fetch('data/lending.json');
    if (!res.ok) throw new Error('The list of lending markets could not be loaded (HTTP ' + res.status + ').');
    return (list = await res.json());
  }

  /** The tokens that only record a loan. Counting them as well would count the money twice. */
  const receipts = (known) => new Set(Object.entries(known.chains).flatMap(([chain, protocols]) =>
    protocols.flatMap((p) => p.markets.flatMap((m) => m.slice(3).map((a) => chain + ':' + a)))));

  /**
   * How far the collateral can fall against the debt before it may be sold, in percent.
   * @param capacity the debt the collateral supports, in the same units as the debt
   */
  const cushion = (capacity, debt) => (debt > 0 ? Math.max(0, (1 - debt / capacity) * 100) || 0 : null);

  async function readChain(chain, owner, protocols) {
    const { padAddr, word, toBig } = LP.positions._enc;
    const who = padAddr(owner);
    const ask = (calls) => (calls.length ? LP.tokens.multicall(chain, calls) : []);

    const [held, accounts, vai] = await Promise.all([
      ask(protocols.flatMap((p) => p.markets.flatMap((m) => [{ to: m[3], data: SEL.balanceOf + who },
        p.kind === 'aave' ? { to: m[4], data: SEL.balanceOf + who } : { to: m[3], data: SEL.borrowed + who }]))),
      LP.positions.batchCall(chain, protocols.map((p) => ({ to: p.pool,
        data: (p.kind === 'aave' ? SEL.account : SEL.liquidity) + who }))),
      ask(protocols.filter((p) => p.vai).map((p) => ({ to: p.vai, data: SEL.vai + who })))
    ]);
    if (held.includes(null) || vai.includes(null) || accounts.includes(null)) {
      throw new Error('Some lending balances could not be read.');
    }

    let at = 0;
    const rows = protocols.flatMap((p, k) => p.markets.map(([symbol, decimals, token, receipt]) =>
      ({ p, k, symbol, decimals, token, receipt, lent: held[at++], owed: held[at++] })))
      .filter((r) => r.lent > 0n || r.owed > 0n);
    const shares = rows.filter((r) => r.p.kind !== 'aave');
    const got = await ask(rows.map((r) => (r.p.kind === 'aave'
      ? { to: r.p.oracle, data: SEL.price + padAddr(r.token) }
      : { to: r.p.oracle, data: SEL.underlyingPrice + padAddr(r.receipt) }))
      .concat(shares.map((r) => ({ to: r.receipt, data: SEL.rate }))));
    // Venus and Moonwell receipts are shares, worth more underlying as interest builds up.
    shares.forEach((r, i) => {
      const rate = got[rows.length + i];
      if (rate === null) throw new Error('Some lending balances could not be read.');
      r.lent = r.lent * rate / (10n ** 18n);
    });

    const errors = [];
    const found = protocols.map((p, k) => {
      const side = (key) => rows.map((r, i) => [r, got[i]]).filter(([r]) => r.k === k && r[key] > 0n).map(([r, price]) => {
        const amount = Number(r[key]) / Math.pow(10, r.decimals);
        const usd = price > 0n ? Number(price) / Math.pow(10, p.kind === 'aave' ? 8 : 36 - r.decimals) : null;
        return { symbol: r.symbol, address: r.token, amount, usd, valueUsd: usd === null ? null : amount * usd };
      }).sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0));
      const lent = side('lent'), owed = side('owed');
      if (p.vai && vai[0] > 0n) {
        // VAI is minted against the collateral, and Venus counts it as one dollar whatever it trades at.
        const amount = Number(vai[0]) / 1e18;
        owed.push({ symbol: 'VAI', address: null, amount, usd: 1, valueUsd: amount });
      }
      const sum = (l) => l.reduce((a, r) => a + (r.valueUsd || 0), 0);
      const lentUsd = sum(lent), owedUsd = sum(owed);
      const figure = (i) => Number(toBig(word(accounts[k], i))) / (p.kind === 'aave' ? 1e8 : 1e18);
      if (lent.concat(owed).some((r) => r.valueUsd === null)) errors.push(p.name + ' gave no price for some assets.');
      let left = null;
      if (owedUsd > 0 && p.kind === 'aave') {
        const debt = figure(1);
        if (debt - owedUsd > Math.max(1, debt * 0.01)) errors.push('Aave reports more debt than was found here, so a market may be missing.');
        left = cushion(debt * Number(toBig(word(accounts[k], 5))) / 1e18, debt);
      } else if (owedUsd > 0) {
        left = cushion(owedUsd + figure(1) - figure(2), owedUsd);
      }
      return { chain, name: p.name, lent, owed, lentUsd, owedUsd, netUsd: lentUsd - owedUsd, cushion: left };
    }).filter((a) => a.lent.length || a.owed.length);
    return { chain, accounts: found, errors };
  }

  /** Every chain at once. A chain that fails is reported, not counted as owing nothing. */
  async function scanAll(owner) {
    const known = await load();
    const per = await Promise.all(LP.positions.chains().filter((c) => known.chains[c]).map((chain) =>
      readChain(chain, owner, known.chains[chain]).catch((e) => ({ chain, accounts: [], errors: [e.message || String(e)] }))));
    return {
      accounts: per.flatMap((r) => r.accounts).sort((a, b) => (b.lentUsd + b.owedUsd) - (a.lentUsd + a.owedUsd)),
      errors: per.flatMap((r) => r.errors.map((message) => ({ chain: r.chain, message }))),
      receipts: receipts(known)
    };
  }

  return { scanAll, readChain, receipts, cushion, load };
})();
