/*
 * An address, however you want to give it.
 *
 * The important design point: this feature needs an ADDRESS, not a wallet. Pasting one works
 * identically to connecting, lets you look at any address rather than only your own, and asks
 * nothing of you. Connecting is offered as a convenience for filling the field in, not as a
 * requirement, and the paste box comes first in the UI for that reason.
 *
 * What this will never do:
 *
 *   - ask for a signature. Reading positions needs no proof you own the address.
 *   - build, send or suggest a transaction.
 *   - ask for a seed phrase or private key, which nothing legitimate ever does.
 *
 * It calls exactly one wallet method, eth_requestAccounts, and reads the first account. Anything
 * beyond that would be a reason for someone to distrust the page, and there is no feature here
 * worth that.
 */
window.LP = window.LP || {};

LP.wallet = (function () {
  const state = {
    address: null,
    source: null,        // 'wallet' | 'typed'
    connecting: false,
    error: null
  };

  /*
   * The address and what it held are kept in this browser, so the analyser can fill itself in
   * and a return visit does not start from an empty box. Neither is uploaded. forget() removes
   * both. Storage throws when it is blocked, and then nothing is remembered.
   */
  const KEY = 'poollens.wallet.v1';
  const FRESH_MS = 24 * 3600 * 1000;    // older than this, a dollar value is history

  function stored() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; }
  }
  function store(o) {
    try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) { /* see above */ }
  }

  function restore() {
    const s = stored();
    if (!state.address && isAddress(s.address)) { state.address = s.address; state.source = 'remembered'; }
    return state.address;
  }

  // Which position a link from the wallet list was about, when a pool holds more than one.
  const picked = typeof location === 'undefined' ? null
    : (/[?&]pos=(\d+)/.exec(location.search) || [])[1] || null;

  function rememberPositions(scan) {
    if (!state.address) return;
    store({ address: state.address, at: scan.at, positions: scan.positions
      .filter((p) => p.pool && p.lo > 0)
      .map((p) => ({ chain: p.chain, pool: p.pool.toLowerCase(), token0: p.token0, token1: p.token1,
        lo: p.lo, hi: p.hi, inRange: p.inRange, valueUsd: p.valueUsd, feesUsd: p.feesUsd,
        rewardsUsd: p.rewardsUsd, reward: p.reward ? p.reward.symbol : null, feesToFarm: !!p.feesToFarm,
        closed: p.closed, staked: p.staked, dex: p.dex, tokenId: p.tokenId })) });
  }

  /**
   * What the remembered address holds in this pool, the one asked for and then the largest, with the range turned round to
   * match the pool. The chain orders a pair by address and the price source orders it by meaning,
   * so half the time one is the reciprocal of the other.
   */
  function heldIn(pool) {
    const s = stored();
    if (!s.positions || !(Date.now() - s.at < FRESH_MS)) return [];
    const base = String(pool.baseTokenId || '').split('_').pop().toLowerCase();
    return s.positions
      .filter((p) => p.chain === pool.network && p.pool === String(pool.address).toLowerCase())
      .map((p) => {
        const same = base === p.token0.toLowerCase();
        if (!same && base !== p.token1.toLowerCase()) return null;
        const lo = same ? p.lo : 1 / p.hi, hi = same ? p.hi : 1 / p.lo;
        const k = hi / lo;
        return Object.assign({}, p, { lo, hi, owner: s.address, at: s.at,
          fullRange: k > 1e6,
          // The symmetric width with the same proportions, for panels that think in ±%.
          rangePct: k > 1e6 ? null : ((k - 1) / (k + 1)) * 100 });
      })
      .filter(Boolean)
      .sort((a, b) => (b.tokenId === picked) - (a.tokenId === picked) || (b.valueUsd || 0) - (a.valueUsd || 0));
  }

  const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || '').trim());
  const short = (a) => a ? a.slice(0, 6) + '…' + a.slice(-4) : '';

  /** Is there an injected provider at all? */
  const available = () => typeof window.ethereum !== 'undefined';

  /**
   * Ask the wallet which account it is willing to share.
   *
   * Deliberately the only wallet call in the codebase. No signature, no chain switch, no
   * transaction — the page has nothing to do with an address except read public chain state
   * about it.
   */
  async function connect() {
    if (!available()) {
      state.error = 'No wallet extension found in this browser. Paste an address instead — ' +
        'it does exactly the same thing here.';
      return null;
    }
    state.connecting = true;
    state.error = null;
    try {
      const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
      const a = Array.isArray(accounts) ? accounts[0] : null;
      if (!isAddress(a)) throw new Error('The wallet did not return an address.');
      state.address = a.toLowerCase();
      state.source = 'wallet';
      store({ address: state.address });
      return state.address;
    } catch (e) {
      // 4001 is the standard "user rejected" code; it is a choice, not a failure.
      state.error = (e && e.code === 4001)
        ? 'Connection declined. You can paste an address instead.'
        : 'Could not read an address from the wallet. ' + ((e && e.message) || '');
      return null;
    } finally {
      state.connecting = false;
    }
  }

  /** Use a typed or pasted address. Works for any address, including ones you do not own. */
  function setAddress(a) {
    const v = String(a || '').trim();
    if (!isAddress(v)) {
      state.error = 'That is not a valid address. It should be 0x followed by 40 characters.';
      return null;
    }
    state.address = v.toLowerCase();
    state.source = 'typed';
    state.error = null;
    if (stored().address !== state.address) store({ address: state.address });
    return state.address;
  }

  /** Drop the address and everything remembered about it. */
  function forget() {
    try { localStorage.removeItem(KEY); } catch (e) { /* nothing was stored */ }
    state.address = null;
    state.source = null;
    state.error = null;
  }

  return { connect, setAddress, forget, restore, rememberPositions, heldIn, available, isAddress, short,
           address: () => state.address, source: () => state.source,
           error: () => state.error, state: () => state };
})();
