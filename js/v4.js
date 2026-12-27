/*
 * Uniswap v4 positions.
 *
 * Every other position manager can be asked "which are this address's?". The v4 one only says how
 * many there are. It numbers positions as it creates them, though, and some public nodes still know
 * what it said at any past block. So the count is read at a couple of dozen blocks, the stretches
 * where it went up are split again, and once a stretch covers few enough numbers each one is asked
 * who owns it. Three or four rounds find a position among millions.
 *
 * One that was sent to the address, not created by it, was numbered at some other time. Its stretch
 * is split further, down to so few blocks that a node will list the transfers in them. Whatever is
 * still missing at the end shows in the count, and the page says so.
 */
window.LP = window.LP || {};

LP.v4 = (function () {
  /*
   * manager: from docs.uniswap.org/contracts/v4/deployments. It and the viewer in positions.js name
   * the same PoolManager, checked on every chain on 2026-12-27. past: nodes that answer for blocks years old, and how
   * many questions each takes at once. The second is asked when the first will not answer.
   * unlisted: no free node lists transfers here, so a position sent to the address cannot be traced.
   * since: a block at which v4 was not there yet, where that saves looking through years of nothing. Arbitrum has no such node, but its own lists transfers.
   */
  const CHAINS = {
    eth: { since: 21370000, manager: '0xbd216513d74c8cf14cf4747e6aaa6420ff64ee9e', past: [['https://eth.drpc.org', 3], ['https://rpc.mevblocker.io', 10]] },
    base: { unlisted: true, manager: '0x7c5f5a4bbd8fd63184577525326123b519429bdc', past: [['https://mainnet.base.org', 12], ['https://base.drpc.org', 3]] },
    bsc: { unlisted: true, manager: '0x7a4a5c919ae2541aed11041a1aeee68f1287f95b', past: [['https://bsc-mainnet.public.blastapi.io', 20], ['https://bsc.drpc.org', 3]] },
    optimism: { since: 129000000, manager: '0x3c3ea4b57a46241e54610e5f022e5c45859a1017', past: [['https://mainnet.optimism.io', 6], ['https://optimism.drpc.org', 3]] },
    polygon_pos: { since: 64000000, manager: '0x1ec2ebf4f37e7363fdfe3551602425af0b3ceef9', past: [['https://polygon.drpc.org', 10]] },
    arbitrum: { manager: '0xd88f38f930b7952f2db2432cb002e7abbf3dd869',
      logs: { url: 'https://arb1.arbitrum.io/rpc', step: 10000000, from: 290000000 } },
    unichain: { manager: '0x4529a01c7a0410167c5740c487a8de60232617bf', past: [['https://mainnet.unichain.org', 10]] },
    'world-chain': { manager: '0xc585e0f504613b5fbf874f21af14c65260fb41fa', past: [['https://worldchain-mainnet.g.alchemy.com/public', 20]] },
    'x-layer': { since: 39000000, manager: '0xcf1eafc6928dc385a342e7c6491d371d2871458b', past: [['https://xlayerrpc.okx.com', 10]] },
    ink: { manager: '0x1b35d13a2e2528f192637f14b05f0dc0e7deb566', past: [['https://ink-rpc.publicnode.com', 20]] },
    soneium: { manager: '0x1b35d13a2e2528f192637f14b05f0dc0e7deb566', past: [['https://rpc.soneium.org', 20]] },
    celo: { since: 43000000, manager: '0xf7965f3981e4d5bc383bfbcb61501763e9068ca9', past: [['https://forno.celo.org', 20]] },
    monad: { manager: '0x5b7ec4a94ff9bedb700fb82ab09d5846972f4016', past: [['https://rpc.monad.xyz', 20]] },
    robinhood: { manager: '0x58daec3116aae6d93017baaea7749052e8a04fa7', past: [['https://robinhood.drpc.org', 3]] },
    arc: { manager: '0x6049c9a0e26405c0985f9e3685c87d0ae917f82b', past: [['https://arc.drpc.org', 10]] },
    hyperevm: { manager: '0x0d7ab5b3db668128aff6f70c4ebc71d7d4da9bf9', past: [['https://rpc.hyperliquid.xyz/evm', 20]] }
  };

  const ZERO = '0x' + '0'.repeat(40);
  const CLOCK = '0xca11bde05977b3631167028862be2a173976ca11';
  const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const SEL = { balanceOf: '0x70a08231', nextId: '0x75794a3c', ownerOf: '0x6352211e', 
    info: '0x7ba03aad', liquidity: '0x1efeed33', slot0: '0xc815641c', inside: '0x53e9c1fb', position: '0xdacf1d2f', decimals: '0x313ce567' };

  const PROBES = 24;          // blocks looked at in one round, fewer where a node takes few at once
  const MOST_PROBES = 240;    // and in all: these nodes are free and shared
  const WINDOW = 1000;        // few enough position numbers to ask each for its owner
  const SPAN = 100;           // blocks whose transfers every one of these nodes will list
  const PATIENCE = 14000;     // milliseconds for one chain's search

  const LONGEST = 25000;      // the same, with every node being slow

  const P = () => LP.positions;
  const enc = () => LP.positions._enc;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ------------------------------------------------------------------ keccak */

  const M64 = (1n << 64n) - 1n;
  const rot = (x, n) => (n ? ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64 : x);
  const ROUNDS = (() => {
    const out = [];
    let r = 1;
    for (let i = 0; i < 24; i++) {
      let c = 0n;
      for (let j = 0; j < 7; j++) {
        if (r & 1) c ^= 1n << BigInt((1 << j) - 1);
        r = (r << 1) ^ ((r >> 7) * 0x171);
      }
      out.push(c);
    }
    return out;
  })();

  /** keccak-256 of hex, as hex, both without 0x. A pool's id is the hash of what defines it. */
  function keccak(hex) {
    const b = (hex.match(/../g) || []).map((h) => parseInt(h, 16)), rate = 136;
    b.push(1);
    while (b.length % rate) b.push(0);
    b[b.length - 1] |= 0x80;
    let A = Array(25).fill(0n);
    for (let o = 0; o < b.length; o += rate) {
      for (let i = 0; i < rate / 8; i++) {
        let v = 0n;
        for (let k = 7; k >= 0; k--) v = (v << 8n) | BigInt(b[o + i * 8 + k]);
        A[i] ^= v;
      }
      for (const rc of ROUNDS) {
        const C = [0, 1, 2, 3, 4].map((x) => A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20]);
        const D = C.map((_, x) => C[(x + 4) % 5] ^ rot(C[(x + 1) % 5], 1));
        A = A.map((v, i) => v ^ D[i % 5]);
        let x = 1, y = 0, cur = A[1];
        for (let t = 0; t < 24; t++) {
          [x, y] = [y, (2 * x + 3 * y) % 5];
          const next = A[x + 5 * y];
          A[x + 5 * y] = rot(cur, ((t + 1) * (t + 2) / 2) % 64);
          cur = next;
        }
        for (let q = 0; q < 25; q += 5) {
          const row = A.slice(q, q + 5);
          for (let i = 0; i < 5; i++) A[q + i] = row[i] ^ (~row[(i + 1) % 5] & M64 & row[(i + 2) % 5]);
        }
        A[0] ^= rc;
      }
    }
    let out = '';
    for (let i = 0; i < 4; i++) for (let k = 0; k < 8; k++) out += Number((A[i] >> BigInt(8 * k)) & 255n).toString(16).padStart(2, '0');
    return out;
  }

  /* ------------------------------------------------------- which are theirs - */

  /** These nodes are asked by many people at once, so a refusal is worth waiting out. */
  async function again(ask) {
    for (let attempt = 0; ; attempt++) {
      try { return await ask(attempt); } catch (e) {
        if (attempt === 3) throw e;
        await pause(1200 * (attempt + 1));
      }
    }
  }

  /** Two numbers at each past block: how many the address held, and the next number to be given out. */
  async function lookBack(chain, owner, blocks) {
    const c = CHAINS[chain], { padAddr } = enc();
    const data = LP.tokens.encode([{ to: c.manager, data: SEL.balanceOf + padAddr(owner) }, { to: c.manager, data: SEL.nextId }]);
    const calls = blocks.map((b) => ({ to: CLOCK, data, block: '0x' + b.toString(16) }));
    const got = await again(async (attempt) => {
      const [url, most] = c.past[attempt % c.past.length];
      // A node that takes three at a time gets two such batches at once, or it would take all day.
      const half = most > 3 ? calls.length : Math.ceil(calls.length / 2 / most) * most;
      const r = (await Promise.all([calls.slice(0, half), calls.slice(half)].map((part) =>
        P().batchOnce(chain, part, most, url, 6000)))).flat();
      if (r.every((h) => !h)) throw new Error('the node would not answer about past blocks.');
      return r;
    });
    return got.map((h) => {
      if (!h) return null;                    // not answered, which is not the same as zero
      const [held, next] = LP.tokens.decode(h, 2);
      return { held: Number(held || 0n), next: Number(next || 1n) };
    });
  }

  async function owned(chain, owner, ids) {
    if (!ids.length) return [];
    const { padNum } = enc(), me = BigInt(owner);
    const who = await LP.tokens.multicall(chain, ids.map((id) => ({ to: CHAINS[chain].manager, data: SEL.ownerOf + padNum(id) })));
    return ids.filter((_, i) => who[i] === me);
  }

  /** One question to one of these nodes. */
  const node = (urls, method, params) => again(async (attempt) => {
    const res = await fetch(urls[attempt % urls.length], { method: 'POST', headers: { 'content-type': 'application/json' },
      signal: typeof AbortSignal === 'undefined' ? undefined : AbortSignal.timeout(6000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const j = await res.json();
    if (!j || !j.result) throw new Error('the node did not answer.');
    return j.result;
  });

  /** Position numbers sent to the address within a few blocks. */
  async function sentTo(chain, owner, g) {
    const r = await node(CHAINS[chain].past.map((n) => n[0]), 'eth_getLogs', [{ address: CHAINS[chain].manager, topics: [TRANSFER, null, '0x' + enc().padAddr(owner)],
      fromBlock: '0x' + (g.lo + 1).toString(16), toBlock: '0x' + g.hi.toString(16) }]);
    return [...new Set(r.map((l) => Number(BigInt(l.topics[3]))))];
  }

  async function searchPast(chain, owner, count, next, most, found) {
    // Asked of the node itself: on Robinhood Chain a contract is told Ethereum's block number.
    const head = parseInt(await node([P().RPC[chain], P().BACKUP[chain] || CHAINS[chain].past[0][0]], 'eth_blockNumber', []), 16);
    if (!(head > 1)) throw new Error('the node did not say which block it is at.');
    const end = Date.now() + PATIENCE;
    const round = Math.min(PROBES, Math.max(12, 2 * CHAINS[chain].past[0][1]));
    let gaps = [{ lo: CHAINS[chain].since || 1, hi: head, held0: 0, held1: count, id0: 1, id1: next }], spent = 0;
    while (found.size < most && gaps.length && Date.now() < end) {
      // Where the count rose, newest first. Then the rest, for one bought as another was sold.
      const rose = gaps.filter((g) => g.held1 > g.held0);
      const todo = (rose.length ? rose : gaps).sort((a, b) => b.hi - a.hi);
      const tight = todo.filter((g) => g.sent && g.hi - g.lo <= SPAN).slice(0, 4);
      if (tight.length) {
        // A stretch that is not answered for leaves its position untraced, and the count says so.
        const ids = (await Promise.all(tight.map((g) => sentTo(chain, owner, g).catch(() => [])))).flat();
        (await owned(chain, owner, ids)).forEach((id) => found.add(id));
        gaps = gaps.filter((g) => !tight.includes(g));
        continue;
      }
      const near = todo.filter((g) => !g.sent && g.id1 - g.id0 <= WINDOW).slice(0, 4);
      if (near.length) {
        const ids = near.flatMap((g) => Array.from({ length: g.id1 - g.id0 }, (_, i) => g.id0 + i));
        (await owned(chain, owner, ids)).forEach((id) => found.add(id));
        gaps = gaps.filter((g) => !near.includes(g));
        // The count rose by more than was created there: the rest came from someone else.
        for (const g of near) {
          const here = [...found].filter((id) => id >= g.id0 && id < g.id1).length;
          if (!CHAINS[chain].unlisted && g.held1 - g.held0 > here) gaps.push(Object.assign({}, g, { sent: true }));
        }
        continue;
      }
      if (spent >= MOST_PROBES) break;
      const wide = todo.slice(0, Math.min(6, round / 2)), each = Math.floor(round / wide.length);
      const cuts = wide.map((g) => [...new Set(Array.from({ length: each }, (_, i) =>
        Math.round(g.lo + (g.hi - g.lo) * (i + 1) / (each + 1))))].filter((b) => b > g.lo && b < g.hi));
      const seen = await lookBack(chain, owner, cuts.flat());
      spent += seen.length;
      let at = 0;
      gaps = gaps.filter((g) => !wide.includes(g));
      wide.forEach((g, k) => {
        const marks = [{ b: g.lo, held: g.held0, next: g.id0 }];
        for (const b of cuts[k]) { const s = seen[at++]; if (s) marks.push({ b, held: s.held, next: s.next }); }
        marks.push({ b: g.hi, held: g.held1, next: g.id1 });
        // A stretch that no cut landed in cannot be split further.
        if (marks.length === 2) return;
        for (let i = 1; i < marks.length; i++) {
          const a = marks[i - 1], z = marks[i];
          // Nothing was created, or nothing was left by the end: there is nothing here to find.
          const rise = z.held - a.held;
          if (z.held === 0 || (z.next === a.next && CHAINS[chain].unlisted) || (rise <= 0 && (g.sent || z.next === a.next))) continue;
          // Already found on an earlier visit, which is what lets a second look go further.
          if (rise > 0 && !g.sent && [...found].filter((id) => id >= a.next && id < z.next).length >= rise) continue;
          gaps.push({ lo: a.b, hi: z.b, held0: a.held, held1: z.held, id0: a.next, id1: z.next, sent: g.sent || z.next === a.next });
        }
      });
    }
  }

  /** Arbitrum: every transfer to the address, from the contract's own record. */
  async function searchLogs(chain, owner, most, found) {
    const { manager, logs } = CHAINS[chain];
    const ask = async (body) => {
      const r = await fetch(logs.url, { method: 'POST', headers: { 'content-type': 'application/json' },
        signal: typeof AbortSignal === 'undefined' ? undefined : AbortSignal.timeout(15000), body: JSON.stringify(body) });
      if (!r.ok) throw new Error('the node returned HTTP ' + r.status + '.');
      return r.json();
    };
    const head = parseInt((await again(() => ask({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }))).result, 16);
    const body = [];
    for (let to = head; to > logs.from; to -= logs.step) {
      body.push({ jsonrpc: '2.0', id: body.length, method: 'eth_getLogs', params: [{ address: manager,
        topics: [TRANSFER, null, '0x' + enc().padAddr(owner)],
        fromBlock: '0x' + Math.max(logs.from, to - logs.step + 1).toString(16), toBlock: '0x' + to.toString(16) }] });
    }
    const res = await again(async () => {
      const r = await ask(body);
      if (!Array.isArray(r) || r.some((x) => !x.result)) throw new Error('the node did not list every transfer.');
      return r;
    });
    const ids = [...new Set(res.flatMap((r) => r.result.map((l) => Number(BigInt(l.topics[3])))))].sort((a, b) => b - a);
    for (let i = 0; i < ids.length && found.size < most; i += 500) {
      (await owned(chain, owner, ids.slice(i, i + 500))).forEach((id) => found.add(id));
    }
  }

  /*
   * What was found is kept, so that a second look asks these nodes nothing, and so that a search
   * that ran out of time carries on from where it was.
   */
  const KEY = 'poollens.v4.v1';
  const stored = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
  const keep = (all) => { try { localStorage.setItem(KEY, JSON.stringify(all)); } catch (e) { /* private mode */ } };
  const keyOf = (chain, owner) => chain + ':' + owner.toLowerCase();
  function forget(owner) {
    const all = stored();
    for (const k of Object.keys(all)) if (k.endsWith(':' + owner.toLowerCase())) delete all[k];
    if (Object.keys(all).length) keep(all); else try { localStorage.removeItem(KEY); } catch (e) { /* as above */ }
  }

  async function locate(chain, owner, count, next) {
    const most = Math.min(count, P().MAX_NFTS), k = keyOf(chain, owner);
    const before = (stored()[k] || []).filter((id) => Number.isInteger(id) && id > 0);
    const found = new Set(await owned(chain, owner, before));
    let problem = null;
    if (found.size < most) {
      try {
        // A node can hang and be retried in every round. What was found by then still counts.
        await Promise.race([CHAINS[chain].logs ? searchLogs(chain, owner, most, found) : searchPast(chain, owner, count, next, most, found),
          pause(LONGEST).then(() => { throw new Error('the search took too long.'); })]);
      } catch (e) { problem = e.message || String(e); }
      const all = stored();
      all[k] = [...found];
      keep(all);
    }
    return { ids: [...found].sort((a, b) => b - a).slice(0, P().MAX_NFTS), problem };
  }

  /* ---------------------------------------------------------- what they hold - */

  const int24 = (n) => (n >= 0x800000 ? n - 0x1000000 : n);

  /** getPoolAndPositionInfo: five words that define the pool, then the range packed in a sixth. */
  function decodeInfo(hex) {
    const { word, toBig } = enc();
    const info = toBig(word(hex, 5));
    const id = keccak(hex.slice(2, 2 + 5 * 64));
    // The last word repeats the first 25 bytes of the pool's id. If they differ, the hash is wrong.
    if (word(hex, 5).slice(0, 50) !== id.slice(0, 50)) return null;
    const fee = Number(toBig(word(hex, 2)));
    return {
      pool: '0x' + id, token0: '0x' + word(hex, 0).slice(24), token1: '0x' + word(hex, 1).slice(24),
      dynamic: fee === 0x800000, hook: !/^0+$/.test(word(hex, 4)),
      tickLower: int24(Number((info >> 8n) & 0xffffffn)), tickUpper: int24(Number((info >> 32n) & 0xffffffn))
    };
  }

  async function read(chain, ids, errors) {
    const { manager } = CHAINS[chain], view = P().STATE_VIEW[chain], { padNum, padAddr, word, toBig } = enc();
    const signed = (t) => BigInt.asUintN(256, BigInt(t)).toString(16).padStart(64, '0');
    const raw = await P().batchCall(chain, ids.flatMap((id) => [{ to: manager, data: SEL.info + padNum(id) },
      { to: manager, data: SEL.liquidity + padNum(id) }]));
    const list = ids.map((id, i) => {
      const a = raw[2 * i], b = raw[2 * i + 1];
      if (!a || !b) { errors.push('Uniswap v4 position ' + id + ' could not be read.'); return null; }
      const liquidity = toBig(word(b, 0));
      if (liquidity === 0n) return null;           // closed
      const d = decodeInfo(a);
      if (!d) { errors.push('Uniswap v4 position ' + id + ' could not be read.'); return null; }
      return Object.assign({ kind: 'concentrated', v4: true, dex: 'Uniswap v4', chain, tokenId: String(id), manager,
        holder: null, staked: false, closed: null, slipstream: false, feeTier: null, liquidity: liquidity.toString() }, d);
    }).filter(Boolean);
    if (!list.length) return list;

    // The chain's own coin is address zero here. It has a price under its wrapped token's address.
    const own = LP.tokens.NATIVE[chain], priced = (t) => (t === ZERO ? own.wrapped : t);
    const tokens = [...new Set(list.flatMap((p) => [p.token0, p.token1]))].filter((t) => t !== ZERO);
    const got = await P().batchCall(chain, list.flatMap((p) => {
      const range = signed(p.tickLower) + signed(p.tickUpper), pool = p.pool.slice(2);
      return [{ to: view, data: SEL.slot0 + pool }, { to: view, data: SEL.inside + pool + range },
        { to: view, data: SEL.position + pool + padAddr(manager) + range + padNum(p.tokenId) }];
    }).concat(tokens.map((to) => ({ to, data: SEL.decimals }))));
    const dec = { [ZERO]: 18 };
    tokens.forEach((t, i) => { const h = got[list.length * 3 + i]; dec[t] = h ? Number(toBig(word(h, 0))) : null; });
    const usd = await P().tokenPrices(chain, list.flatMap((p) => [priced(p.token0), priced(p.token1)]), errors);

    list.forEach((p, i) => {
      const [slot, inside, mine] = got.slice(3 * i, 3 * i + 3);
      const d0 = dec[p.token0], d1 = dec[p.token1];
      if (!slot || d0 === null || d1 === null) return;
      const lpFee = Number(toBig(word(slot, 3)));
      p.feeTier = p.dynamic && !lpFee ? null : lpFee / 10000;
      const h = P().holdings(p, toBig(word(slot, 0)), int24(Number(toBig(word(slot, 1)) & 0xffffffn)), d0, d1);
      if (!h) return;
      Object.assign(p, h);
      const u0 = (usd[priced(p.token0)] || {}).usd, u1 = (usd[priced(p.token1)] || {}).usd;
      // One contract holds every pool, so there is no telling what this one could pay for a token
      // that nothing else prices. Both need a price of their own.
      const $ = u0 > 0 && u1 > 0 && P().believable(usd[priced(p.token0)], h.amount0) && P().believable(usd[priced(p.token1)], h.amount1)
        ? P().dollarPrices(u0, u1, h.price) : null;
      p.usd0 = $ ? $.usd0 : null;
      p.usd1 = $ ? $.usd1 : null;
      p.valueUsd = $ ? h.amount0 * $.usd0 + h.amount1 * $.usd1 : null;
      // Growth is a counter that is meant to wrap round.
      const due = (k, d) => (inside && mine ? Number(BigInt.asUintN(256, toBig(word(inside, k)) - toBig(word(mine, k + 1))) *
        BigInt(p.liquidity) >> 128n) / Math.pow(10, d) : null);
      p.fees0 = due(0, d0);
      p.fees1 = due(1, d1);
      p.owedFees = p.fees0 > 0 || p.fees1 > 0;
      p.feesUsd = $ && p.fees0 !== null ? p.fees0 * $.usd0 + p.fees1 * $.usd1 : null;
      p.idle = !h.inRange;
    });
    return list;
  }

  /** Everything one address has in Uniswap v4 on one chain. */
  async function readChain(chain, owner) {
    const out = { positions: [], truncated: [], untraced: [], errors: [] };
    const c = CHAINS[chain];
    if (!c || !LP.tokens) return out;
    try {
      const { word, toBig, padAddr } = enc();
      const [a, b] = await P().batchCall(chain, [{ to: c.manager, data: SEL.balanceOf + padAddr(owner) }, { to: c.manager, data: SEL.nextId }]);
      if (!a || !b) throw new Error('no answer');
      const count = Number(toBig(word(a, 0)));
      if (!count) return out;
      const { ids, problem } = await locate(chain, owner, count, Number(toBig(word(b, 0))));
      if (problem) out.errors.push('Uniswap v4 positions could not all be read: ' + problem);
      else if (count > P().MAX_NFTS && ids.length === P().MAX_NFTS) out.truncated.push({ kind: 'truncated', dex: 'Uniswap v4', chain, total: count, shown: ids.length });
      else if (ids.length < Math.min(count, P().MAX_NFTS)) out.untraced.push({ chain, total: count, missing: count - ids.length });
      out.positions = await read(chain, ids, out.errors);
    } catch (e) { out.errors.push('Uniswap v4 could not be read: ' + (e.message || e)); }
    return out;
  }

  return { CHAINS, keccak, decodeInfo, read, readChain, forget };
})();
