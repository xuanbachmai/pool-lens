/*
 * Find the liquidity positions an address actually holds.
 *
 * Read straight from the chain over public RPC, with no API key, no account and no library.
 * Everything is a plain eth_call, and calls are sent as JSON-RPC batches so a scan is a handful
 * of HTTP requests rather than hundreds.
 *
 * There are two kinds of position and they are found in completely different ways, which is the
 * thing that makes this harder than it first looks:
 *
 *   CONSTANT-PRODUCT pools issue a fungible ERC-20 LP token, so holding one is simply a
 *   balanceOf. Finding them means checking a list of candidate pools.
 *
 *   CONCENTRATED pools do not. A v3-style position is an NFT held by a position manager, with
 *   its range and liquidity stored against the token id. Finding them means asking the manager
 *   how many the address holds, then walking them.
 *
 * Checking balances alone would therefore miss most of the money: on Base the concentrated
 * pools hold several times what the v2-style ones do. Both paths are implemented.
 *
 * Finding a position is half of it. enrich() then reads the pool's price, works out what the
 * position holds, and prices it in dollars, so the list says what you have rather than which
 * ticks it sits between.
 *
 * What this cannot see, stated because a position list that silently omits things is worse than
 * no list: anything staked outside the PancakeSwap and Aero farms below (the farm holds the
 * position, not you), Uniswap v4 (read by js/v4.js instead), anything inside a vault or
 * auto-compounder, and any DEX whose position manager is not in the table below.
 */
window.LP = window.LP || {};

LP.positions = (function () {
  const U = () => LP.util;

  /* Public RPCs, chosen because they answer browser requests with CORS headers. */
  const RPC = {
    base: 'https://base-rpc.publicnode.com',
    bsc: 'https://bsc-rpc.publicnode.com',
    eth: 'https://ethereum-rpc.publicnode.com',
    arbitrum: 'https://arbitrum-one-rpc.publicnode.com',
    optimism: 'https://optimism-rpc.publicnode.com',
    polygon_pos: 'https://polygon-bor-rpc.publicnode.com',
    robinhood: 'https://robinhood-rpc.publicnode.com',
    hyperevm: 'https://rpc.hyperliquid.xyz/evm',
    monad: 'https://rpc1.monad.xyz',
    arc: 'https://arc-rpc.publicnode.com',
    avax: 'https://avalanche-c-chain-rpc.publicnode.com',
    plasma: 'https://rpc.plasma.to',
    'x-layer': 'https://rpc.xlayer.tech',
    ink: 'https://ink-rpc.publicnode.com',
    xdai: 'https://gnosis-rpc.publicnode.com',
    mantle: 'https://mantle-rpc.publicnode.com',
    'world-chain': 'https://worldchain-mainnet.g.alchemy.com/public',
    unichain: 'https://unichain-rpc.publicnode.com',
    berachain: 'https://berachain-rpc.publicnode.com',
    linea: 'https://linea-rpc.publicnode.com',
    celo: 'https://celo-rpc.publicnode.com',
    sonic: 'https://sonic-rpc.publicnode.com',
    zksync: 'https://mainnet.era.zksync.io',
    soneium: 'https://soneium-rpc.publicnode.com',
    scroll: 'https://scroll-rpc.publicnode.com',
    opbnb: 'https://opbnb-rpc.publicnode.com'
  };
  /* Asked when the first one fails. On 2026-12-26 Base's own node took ten times as long over the
   * same eighty calls and refused some of them, which is why it is second. */
  const BACKUP = {
    base: 'https://mainnet.base.org', bsc: 'https://bsc-dataseed.binance.org',
    hyperevm: 'https://rpc.hypurrscan.io', monad: 'https://rpc.monad.xyz',
    avax: 'https://api.avax.network/ext/bc/C/rpc', 'x-layer': 'https://xlayerrpc.okx.com',
    ink: 'https://rpc-gel.inkonchain.com', xdai: 'https://rpc.gnosischain.com', mantle: 'https://rpc.mantle.xyz',
    unichain: 'https://mainnet.unichain.org', berachain: 'https://rpc.berachain.com', linea: 'https://rpc.linea.build',
    celo: 'https://forno.celo.org', sonic: 'https://rpc.soniclabs.com', soneium: 'https://rpc.soneium.org',
    scroll: 'https://rpc.scroll.io', opbnb: 'https://opbnb-mainnet-rpc.bnbchain.org',
    eth: 'https://eth.drpc.org', polygon_pos: 'https://polygon.drpc.org', robinhood: 'https://robinhood.drpc.org',
    arc: 'https://arc.drpc.org', arbitrum: 'https://arb1.arbitrum.io/rpc'
  };

  /* The most questions these take in one batch, measured on 2026-12-27. The others take twenty. */
  const MAX_BATCH = { 'https://rpc.xlayer.tech': 10, 'https://xlayerrpc.okx.com': 10,
    'https://mainnet.unichain.org': 10, 'https://rpc.scroll.io': 10, 'https://rpc.mantle.xyz': 5,
    'https://eth.drpc.org': 3, 'https://robinhood.drpc.org': 3, 'https://polygon.drpc.org': 10, 'https://arc.drpc.org': 10 };

  /*
   * Concentrated-liquidity position managers. Each holds positions as NFTs with the same
   * Uniswap v3 interface, which is why one decoder serves all of them. The factory is what turns
   * a token pair into its pool; each was read from the manager's own factory() on 2026-12-25.
   *
   * Slipstream differs in one field: where the others return the fee, it returns the tick
   * spacing, and the fee has to be asked of the pool.
   *
   * From Robinhood Chain down, every manager was checked on 2026-12-27 by taking ten of its real
   * positions and following each one to a pool with a live price.
   */
  const UNI = '0x1F98431c8aD98523631AE4a59f267346ea31F984';
  const CAKE = '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865';
  const CAKE_NPM = '0x46A15B0b27311cedF172AB29E4f4766fbE7F4364';
  /*
   * Aerodrome and Velodrome became Aero on 22 October 2026. Their old pools still trade, but every
   * old farm stopped paying that day, so a position left staked in one earns nothing at all.
   * Aero's addresses are from dromos-labs/metadex-slipstream-public, and the older ones from each
   * exchange's own factory registry; all were read back from the contracts on 2026-12-25.
   */
  const CLOSED = '2026-10-22';
  const aero = (factory) => ({ name: 'Aero', address: '0x4857DB576eE0e45F10525eC59527BfD10beeC60b',
    factory, slipstream: true });
  const uni = (address, factory) => ({ name: 'Uniswap v3', address, factory });
  const sushi = (address, factory) => ({ name: 'SushiSwap v3', address, factory });
  const cake = { name: 'PancakeSwap v3', address: CAKE_NPM, factory: CAKE };
  const old = (name, address, factory) => ({ name, address, factory, slipstream: true, closed: CLOSED });

  const MANAGERS = {
    base: [
      { name: 'Uniswap v3', address: '0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1',
        factory: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD' },
      aero('0x9CB220581b91b0C83223012FE69688b92aD07a76'),
      old('Aerodrome', '0x827922686190790b37229fd06084350E74485b72', '0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A'),
      old('Aerodrome', '0xa990c6a764b73bf43cee5bb40339c3322fb9d55f', '0xade65c38cd4849adba595a4323a8c7ddfe89716a'),
      old('Aerodrome', '0xe1f8cd9ac4e4a65f54f38a5cdafca44f6dd68b53', '0xf8f2eb4940cfe7d13603dddd87f123820fc061ef'),
      { name: 'PancakeSwap v3', address: CAKE_NPM, factory: CAKE }
    ],
    bsc: [
      { name: 'Uniswap v3', address: '0x7b8A01B39D58278b5DE7e48c8449c9f4F5170613',
        factory: '0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7' },
      { name: 'PancakeSwap v3', address: CAKE_NPM, factory: CAKE }
    ],
    eth: [
      { name: 'Uniswap v3', address: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88', factory: UNI },
      aero('0xF4Fd2E6c5B60c5b365cd1B96DD6245E6D60414c2'),
      { name: 'PancakeSwap v3', address: CAKE_NPM, factory: CAKE }
    ],
    arbitrum: [
      { name: 'Uniswap v3', address: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88', factory: UNI },
      aero('0x88a60ee77392577c355C0acb2A8d476D5a4EC03a'),
      { name: 'PancakeSwap v3', address: CAKE_NPM, factory: CAKE }
    ],
    optimism: [
      { name: 'Uniswap v3', address: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88', factory: UNI },
      aero('0xfeaB42D90055db3a0616249f76B6002D72266778'),
      old('Velodrome', '0x416b433906b1b72fa758e166e239c43d68dc6f29', '0xcc0bddb707055e04e497ab22a59c2af4391cd12f'),
      old('Velodrome', '0xf7f8ccce99ca2896ec75d3a399d152db96808399', '0xe13dd1fba721aa81a1826d9523ac9bc7d260c879')
    ],
    polygon_pos: [
      { name: 'Uniswap v3', address: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88', factory: UNI }
    ],
    robinhood: [
      uni('0x73991a25c818bf1f1128deaab1492d45638de0d3', '0x1f7d7550b1b028f7571e69a784071f0205fd2efa'),
      aero('0xc63d7338c178e805c544b8f897066bd3bbcbe136'),
      cake
    ],
    hyperevm: [
      { name: 'Project X', address: '0xead19ae861c29bbb2101e834922b2feee69b9091', factory: '0xff7b3e8c00e57ea31477c32a5b52a58eea47b072' },
      { name: 'HyperSwap v3', address: '0x6eda206207c09e5428f281761ddc0d300851fbc8', factory: '0xb1c0fa0b789320044a6f623cfe5ebda9562602e3' }
    ],
    monad: [uni('0x7197e214c0b767cfb76fb734ab638e2c192f4e53', '0x204faca1764b154221e35c0d20abb3c525710498'), cake],
    arc: [
      uni('0x39654a85a4c05127f5fd6ed22caec077a0fb1377', '0xf0db7b58379503491d857db50ac9ece64c653918'),
      aero('0x7f83235643181e440433400a027618cd50879751')
    ],
    avax: [
      uni('0x655c406ebfa14ee2006250925e54ec43ad184f8b', '0x740b1c1de25031c31ff4fc9a62f554a55cdc1bad'),
      sushi('0x18350b048ab366ed601ffdbc669110ecb36016f3', '0x3e603c14af37ebdad31709c4f848fc6ad5bec715')
    ],
    plasma: [uni('0x743e03cceb4af2efa3cc76838f6e8b50b63f184c', '0xcb2436774c3e191c85056d248ef4260ce5f27a9d')],
    'x-layer': [uni('0x315e413a11ab0df498ef83873012430ca36638ae', '0x4b2ab38dbf28d31d467aa8993f6c2585981d6804')],
    ink: [
      uni('0xc0836e5b058bbe22ae2266e1ac488a1a0fd8dce8', '0x640887a9ba3a9c53ed27d0f7e8246a4f933f3424'),
      aero('0x7660bf2adefc687c22906112ca323d60a00358cf')
    ],
    xdai: [
      uni('0xae8fbe656a77519a7490054274910129c9244fa3', '0xe32f7dd7e3f098d518ff19a22d5f028e076489b1'),
      sushi('0xab235da7f52d35fb4551afba11bfb56e18774a65', '0xf78031cbca409f2fb6876bdfdbc1b2df24cf9bef')
    ],
    mantle: [
      { name: 'Agni', address: '0x218bf598d1453383e2f4aa7b14ffb9bfb102d637', factory: '0x25780dc8fc3cfbd75f33bfdab65e969b603b2035' },
      { name: 'FusionX v3', address: '0x5752f085206ab87d8a5ef6166779658add455774', factory: '0x530d2766d1988cc1c000c8b7d00334c14b69ad71' }
    ],
    'world-chain': [uni('0xec12a9f9a09f50550686363766cc153d03c27b5e', '0x7a5028bda40e7b173c278c5342087826455ea25a')],
    unichain: [uni('0x943e6e07a7e8e791dafc44083e54041d743c46e9', '0x1f98400000000000000000000000000000000003')],
    berachain: [{ name: 'Kodiak v3', address: '0xfe5e8c83ffe4d9627a75eaa7fee864768db989bd', factory: '0xd84cbf0b02636e7f53db9e5e45a616e05d710990' }],
    linea: [
      cake,
      uni('0x4615c383f85d0a2bbed973d83ccecf5cb7121463', '0x31fafd4889fa1269f7a13a66ee0fb458f27d72a9'),
      sushi('0x80c7dd17b01855a6d2347444a0fcc36136a314de', '0xc35dadb65012ec5796536bd9864ed8773abc74c4')
    ],
    celo: [uni('0x3d79edaabc0eab6f08ed885c05fc0b014290d95a', '0xafe208a311b21f13ef87e33a90049fc17a7acdec')],
    sonic: [
      uni('0x743e03cceb4af2efa3cc76838f6e8b50b63f184c', '0xcb2436774c3e191c85056d248ef4260ce5f27a9d'),
      sushi('0x0389879e0156033202c44bf784ac18fc02edee4f', '0x46b3fdf7b5cde91ac049936bf0bdb12c5d22202e')
    ],
    zksync: [uni('0x0616e5762c1e7dc3723c50663df10a162d690a86', '0x8fda5a7a8dca67bbcdd10f02fa0649a937215422')],
    soneium: [uni('0x56c1205b0244332011c1e866f4ea5384eb6bfa2c', '0x42ae7ec7ff020412639d443e245d936429fbe717')],
    scroll: [
      uni('0xb39002e4033b162fac607fc3471e205fa2ae5967', '0x70c62c8b8e801124a4aa81ce07b637a3e83cb919'),
      sushi('0x0389879e0156033202c44bf784ac18fc02edee4f', '0x46b3fdf7b5cde91ac049936bf0bdb12c5d22202e')
    ],
    opbnb: [cake]
  };

  /*
   * PancakeSwap's farms. Staking hands the NFT to the farm, so the manager says you own nothing,
   * but the farm keeps the same list-by-owner interface and can be asked directly. Most
   * PancakeSwap positions are staked, so without this the BSC list was missing its main case.
   */
  const FARMS = {
    bsc: [{ name: 'PancakeSwap v3', address: '0x556B9306565093C855AEA9AE92A594704c2Cd59e', manager: CAKE_NPM }],
    eth: [{ name: 'PancakeSwap v3', address: '0x556B9306565093C855AEA9AE92A594704c2Cd59e', manager: CAKE_NPM }],
    base: [{ name: 'PancakeSwap v3', address: '0xC6A2Db661D5a5690172d8eB0a7DEA2d3008665A3', manager: CAKE_NPM }],
    arbitrum: [{ name: 'PancakeSwap v3', address: '0x5e09ACf80C0296740eC5d6F643005a4ef8DaA694', manager: CAKE_NPM }]
  };

  /*
   * What each farm pays in. The price is looked up on the chain named here, because AERO trades
   * mostly on Base wherever it was earned.
   */
  const REWARD = {
    cake: {
      bsc: '0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82', eth: '0x152649ea73beab28c5b49b26eb48f7ead6d4c898',
      base: '0x3055913c90fcc1a6ce9a358911721eeb942013a1', arbitrum: '0x1b896893dfc86bb67cf57767298b9073d2c1ba2c'
    },
    aero: { chain: 'base', address: '0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee' },
    Aerodrome: { chain: 'base', address: '0x940181a94a35a4569e4529a3cdfb74e38fd98631', symbol: 'old AERO' },
    Velodrome: { chain: 'optimism', address: '0x9560e827af36c94d2ac33a39bce1fe78631088db', symbol: 'VELO' }
  };

  /** Everywhere on a chain that can hold a position for an address. */
  const holders = (chain) => (MANAGERS[chain] || [])
    .map((m) => Object.assign({ manager: m.address }, m))
    .concat((FARMS[chain] || []).map((f) => Object.assign({ staked: true }, f,
      { factory: (MANAGERS[chain].find((m) => m.address === f.manager) || {}).factory })));

  /* Function selectors. Hand-encoded because every one of these takes a single word. */
  const SEL = {
    balanceOf: '0x70a08231',
    totalSupply: '0x18160ddd',
    tokenOfOwnerByIndex: '0x2f745c59',
    positions: '0x99fbab88',
    getPool: '0x1698ee82',        // (token0, token1, fee)
    getPoolSpacing: '0x28af8d0b', // (token0, token1, tickSpacing), Slipstream only
    slot0: '0x3850c7bd',
    fee: '0xddca3f43',
    decimals: '0x313ce567',
    collect: '0xfc6f7865',
    pendingCake: '0xce5f39c6',    // (tokenId)
    stakedLength: '0xae775c32',   // (owner), Aero farms from here on
    stakedValues: '0x4b937763',   // (owner)
    earned: '0xd942be03',         // (owner, tokenIds[])
    earnedOld: '0x3e491d47'       // (owner, tokenId)
  };

  const MAX_NFTS = 60;          // a wallet, not a protocol treasury holding 120,000
  const MAX_POOLS = 240;        // candidate v2 pools to check per scan

  /* ------------------------------------------------------------------ encoding */

  const padAddr = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
  const padNum = (n) => BigInt(n).toString(16).padStart(64, '0');
  const word = (hex, i) => hex.slice(2 + i * 64, 2 + (i + 1) * 64);
  const toBig = (h) => { try { return BigInt('0x' + h); } catch { return 0n; } };

  /** Two's-complement int24, which is how ticks come back. */
  function toInt24(h) {
    const v = Number(BigInt('0x' + h.slice(-6)));
    return v >= 0x800000 ? v - 0x1000000 : v;
  }

  /* -------------------------------------------------------------------- rpc -- */

  /**
   * Send many eth_calls in one request.
   *
   * Public RPCs accept a JSON-RPC batch, which turns a scan of hundreds of pools into a few
   * HTTP round trips. Chunked, because a batch of several hundred is refused by some nodes.
   */
  async function batchCall(chain, calls, chunk = 20) {
    const busy = (e) => /rate|limit|did not answer/i.test(e.message || '');
    // The first node, then the second straight away, since it has no reason to be slow as well.
    // Only a limit is worth waiting out; anything else would fail the same way again.
    const nodes = [RPC[chain], BACKUP[chain], RPC[chain], RPC[chain]].filter((u, n) => u || n !== 1);
    for (let attempt = 0; ; attempt++) {
      // A public node can hang for fifteen seconds and then answer. With another to ask, don't wait.
      const patience = attempt === 0 && BACKUP[chain] ? 5000 : 20000;
      try { return await batchOnce(chain, calls, chunk, nodes[attempt], patience); } catch (e) {
        const next = nodes[attempt + 1];
        if (!next) throw e;
        if (next !== nodes[attempt] && next === BACKUP[chain]) continue;
        if (!busy(e)) throw e;
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
  }

  async function batchOnce(chain, calls, chunk, url, patience) {
    if (!url) throw new Error('No public RPC configured for ' + chain + '.');
    const out = new Array(calls.length).fill(null);
    chunk = Math.min(chunk, MAX_BATCH[url] || chunk);

    for (let i = 0; i < calls.length; i += chunk) {
      const slice = calls.slice(i, i + chunk);
      const body = slice.map((c, j) => ({
        jsonrpc: '2.0', id: i + j, method: 'eth_call',
        params: [Object.assign({ to: c.to, data: c.data }, c.from ? { from: c.from } : {}), c.block || 'latest']
      }));
      let res;
      try {
        res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
          signal: typeof AbortSignal === 'undefined' ? undefined : AbortSignal.timeout(patience),
          body: JSON.stringify(body) });
      } catch (e) {
        throw new Error('Could not reach the ' + chain + ' RPC. ' + (e.message || ''));
      }
      if (!res.ok) throw new Error('The ' + chain + ' RPC returned HTTP ' + res.status + '.');
      const json = await res.json();

      /*
       * A batch normally answers with an array. A single object is an error for the whole
       * batch -- Base's public node allows 25 requests a second and counts each call in a
       * batch separately, so an oversized chunk comes back as one rate-limit object. Treating
       * that as data left every result null and looked like "no positions found", which is the
       * worst possible failure for this feature.
       */
      if (!Array.isArray(json)) {
        const msg = (json && json.error && json.error.message) || (json && json.message) || '';
        throw new Error('The ' + chain + ' RPC rejected the batch. ' + msg);
      }
      for (const r of json) {
        // One call in a batch can hit the limit alone. That is not a revert, and not an answer.
        if (r && r.error && /rate|limit reached|too many/i.test(r.error.message || '')) {
          throw new Error('The ' + chain + ' RPC hit its rate limit.');
        }
        // Nor is a node that lost its place in the chain for a moment.
        if (r && r.error && /timeout|timed out|header not found|missing trie|unavailable|internal error/i.test(r.error.message || '')) {
          throw new Error('The ' + chain + ' RPC did not answer every question.');
        }
        // A reverted call is information, not an error: it usually means "not that kind of pool".
        if (r && typeof r.id === 'number') out[r.id] = (r.result && r.result !== '0x') ? r.result : null;
      }
      // Stay under the per-second limit on the next chunk.
      if (i + chunk < calls.length) await new Promise((r) => setTimeout(r, 180));
    }
    return out;
  }

  /* --------------------------------------------- concentrated (NFT) positions */

  /**
   * Positions held in v3-style managers.
   *
   * Three rounds: how many, which ids, then what each one is. Positions with zero liquidity are
   * closed and are dropped — the NFT survives a withdrawal, so counting them would report
   * positions somebody has already exited.
   */
  async function scanConcentrated(chain, owner, onProgress, errors) {
    const found = [];

    for (const m of holders(chain)) {
      const label = m.name + (m.staked ? ' farm' : '');
      if (onProgress) onProgress('Checking ' + label + '…');
      let counts;
      try {
        counts = await batchCall(chain, [{ to: m.address, data: SEL.balanceOf + padAddr(owner) }]);
      } catch (e) {
        /*
         * Skipping quietly was a bug of exactly the kind this module is supposed to avoid: a
         * rate-limited RPC made the manager disappear, and the scan then reported "nothing
         * found" for an address that might hold a great deal. A manager that could not be
         * read is not a manager with no positions, and the difference is the whole point.
         */
        if (errors) errors.push(label + ' could not be read: ' + (e.message || e));
        continue;
      }
      const count = counts[0] ? Number(toBig(word(counts[0], 0))) : 0;
      if (!count) continue;

      const take = Math.min(count, MAX_NFTS);
      // The newest, because an address with hundreds has mostly closed ones at the start.
      const idCalls = [];
      for (let i = count - take; i < count; i++) {
        idCalls.push({ to: m.address, data: SEL.tokenOfOwnerByIndex + padAddr(owner) + padNum(i) });
      }
      const ids = (await batchCall(chain, idCalls))
        .map((h) => (h ? toBig(word(h, 0)) : null)).filter((v) => v !== null);

      found.push(...await readIds(chain, m, ids, (id) => (m.staked ? {
        staked: true, holder: m.address,
        reward: { chain, address: REWARD.cake[chain], symbol: 'CAKE',
          call: { to: m.address, data: SEL.pendingCake + padNum(id) } }
      } : { holder: owner })));

      if (count > take) {
        found.push({ kind: 'truncated', dex: m.name, chain, total: count, shown: take });
      }
    }
    return found;
  }

  /** Look up position ids in the manager that issued them. more(id) says who holds each one. */
  async function readIds(chain, m, ids, more) {
    const positions = await batchCall(chain, ids.map((id) => ({ to: m.manager, data: SEL.positions + padNum(id) })));
    return positions.map((hex, i) => {
        if (!hex) return null;
        const liquidity = toBig(word(hex, 7));
        if (liquidity === 0n) return null;     // closed, the NFT just has not been burned
        return Object.assign({
          kind: 'concentrated',
          dex: m.name,
          chain,
          tokenId: ids[i].toString(),
          token0: '0x' + word(hex, 2).slice(24),
          token1: '0x' + word(hex, 3).slice(24),
          manager: m.manager,
          factory: m.factory,
          staked: false,
          closed: m.closed || null,
          feeTier: m.slipstream ? null : Number(toBig(word(hex, 4))) / 10000,
          poolKey: Number(toBig(word(hex, 4))),
          slipstream: !!m.slipstream,
          tickLower: toInt24(word(hex, 5)),
          tickUpper: toInt24(word(hex, 6)),
          liquidity: liquidity.toString(),
          owedFees: (toBig(word(hex, 10)) > 0n || toBig(word(hex, 11)) > 0n)
        }, more(ids[i]));
    }).filter(Boolean);
  }

  let farmList = null;
  async function farms() {
    if (farmList) return farmList;
    const res = await fetch('data/farms.json');
    if (!res.ok) throw new Error('the farm list returned HTTP ' + res.status);
    return (farmList = await res.json());
  }

  /**
   * Positions staked in Aero's farms, and the Aerodrome and Velodrome ones before it.
   *
   * Each pool has a farm of its own and there is no contract to ask about all of them, so every
   * farm is asked how many positions this address has in it. data/farms.json lists them; see
   * tools/farms.mjs.
   */
  async function scanFarms(chain, owner, list) {
    const found = [];
    const asked = list.flatMap((f) => {
      const m = (MANAGERS[chain] || []).find((x) => x.address.toLowerCase() === f.manager);
      return m ? f.farms.map((to) => ({ to, m: Object.assign({ manager: m.address }, m) })) : [];
    });
    if (!asked.length) return found;
    const counts = await LP.tokens.multicall(chain,
      asked.map((f) => ({ to: f.to, data: SEL.stakedLength + padAddr(owner) })));
    const mine = asked.filter((f, i) => counts[i] > 0n);
    const lists = await batchCall(chain, mine.map((f) => ({ to: f.to, data: SEL.stakedValues + padAddr(owner) })));
    for (let i = 0; i < mine.length; i++) {
      const { to, m } = mine[i];
      if (!lists[i]) throw new Error('a farm would not list its positions');
      const total = Number(toBig(word(lists[i], 1)));
      const shown = Math.min(total, MAX_NFTS);
      const ids = Array.from({ length: shown }, (_, k) => toBig(word(lists[i], 2 + total - shown + k)));
      found.push(...await readIds(chain, m, ids, (id) => ({
        staked: true, holder: to,
        // The farm keeps the swap fees and pays the owner in its token instead.
        feesToFarm: true,
        reward: Object.assign({ symbol: 'AERO' }, m.closed ? REWARD[m.name] : REWARD.aero, {
          call: { to, data: m.closed ? SEL.earnedOld + padAddr(owner) + padNum(id)
            : SEL.earned + padAddr(owner) + padNum(64) + padNum(1) + padNum(id) } })
      })));
      if (total > ids.length) found.push({ kind: 'truncated', dex: m.name, chain, total, shown: ids.length });
    }
    return found;
  }

  /* ----------------------------------------------- what a position is worth - */

  /**
   * What a position holds, from its liquidity, its range and the pool's price.
   *
   * Prices come out as token1 per token0 in whole tokens. Outside the range the price is pinned
   * to the nearer edge, which is what makes the position all one token there.
   */
  function holdings(p, sqrtPriceX96, tick, dec0, dec1) {
    const s = Number(sqrtPriceX96) / 2 ** 96;
    const sa = Math.pow(1.0001, p.tickLower / 2);
    const sb = Math.pow(1.0001, p.tickUpper / 2);
    if (!(s > 0) || !(sb > sa)) return null;
    const L = Number(p.liquidity);
    const c = Math.min(Math.max(s, sa), sb);
    const scale = Math.pow(10, dec0 - dec1);
    return {
      amount0: L * (1 / c - 1 / sb) / Math.pow(10, dec0),
      amount1: L * (c - sa) / Math.pow(10, dec1),
      price: s * s * scale,
      lo: sa * sa * scale,
      hi: sb * sb * scale,
      inRange: tick >= p.tickLower && tick < p.tickUpper
    };
  }

  /**
   * Dollar prices for both tokens, or null.
   *
   * One known price gives the other through the pool. When both are known and they disagree with
   * the pool by more than double, one of them belongs to some other market and there is no telling
   * which, so the position goes unpriced rather than showing a made-up fortune.
   */
  function dollarPrices(usd0, usd1, poolPrice) {
    const a = usd0 > 0 ? usd0 : null, b = usd1 > 0 ? usd1 : null;
    if (!(poolPrice > 0) || (a === null && b === null)) return null;
    if (a !== null && b !== null) {
      const off = a / b / poolPrice;
      return off > 0.5 && off < 2 ? { usd0: a, usd1: b } : null;
    }
    return a !== null ? { usd0: a, usd1: a / poolPrice } : { usd0: b * poolPrice, usd1: b };
  }

  const DS_CHAIN = { base: 'base', bsc: 'bsc', eth: 'ethereum', arbitrum: 'arbitrum',
    optimism: 'optimism', polygon_pos: 'polygon' };

  /*
   * The newer chains take their prices from DefiLlama instead. A handful of thin markets is easy to
   * get wrong: on 2026-12-27 DexScreener's only market for ether on Scroll said $429,616, and its
   * deepest one for CELO said $907 against five cents. DefiLlama scores how sure it is of each
   * price, and one it is not sure of is left out.
   */
  const LLAMA = { robinhood: 'robinhood', hyperevm: 'hyperliquid', monad: 'monad', arc: 'arc', avax: 'avax',
    plasma: 'plasma', 'x-layer': 'xlayer', ink: 'ink', xdai: 'xdai', mantle: 'mantle', 'world-chain': 'wc',
    unichain: 'unichain', berachain: 'berachain', linea: 'linea', celo: 'celo', sonic: 'sonic', zksync: 'era',
    soneium: 'soneium', scroll: 'scroll', opbnb: 'op_bnb' };
  const SURE = 0.9;

  async function llamaPrices(chain, want, errors) {
    const out = {};
    const get = async (list) => {
      const res = await fetch('https://coins.llama.fi/prices/current/' + list.map((t) => LLAMA[chain] + ':' + t).join(','));
      if (!res.ok) throw new Error('prices returned HTTP ' + res.status);
      return (await res.json()).coins || {};
    };
    for (let i = 0; i < want.length; i += 60) {
      const part = want.slice(i, i + 60);
      try {
        const coins = await get(part).catch(() => new Promise((r) => setTimeout(r, 1000)).then(() => get(part)));
        for (const [k, c] of Object.entries(coins)) {
          if (c.price > 0 && c.confidence >= SURE) out[k.split(':').pop().toLowerCase()] = { usd: c.price, depth: Infinity };
        }
      } catch (e) {
        if (!errors) throw e;
        errors.push('Some dollar values are missing: ' + (e.message || e));
      }
    }
    return out;
  }

  const MAX_SINGLES = 20;

  /**
   * Token prices in dollars, from each token's deepest market. Sends token addresses only.
   *
   * A request for thirty tokens returns about thirty markets, not one per token, so some come
   * back with nothing: USDT on Polygon was one. Those are asked for again on their own. A market
   * also prices the token on its other side, which is how most stablecoins appear.
   *
   * With an errors list, a request that fails twice is reported there and the prices that did
   * arrive are kept.
   */
  async function tokenPrices(chain, tokens, errors) {
    const out = {};
    const want = [...new Set(tokens.map((t) => t.toLowerCase()))];
    if (LLAMA[chain]) return llamaPrices(chain, want, errors);
    // pay: what the pool holds of the other token, which is all it could give for this one.
    const take = (t, usd, depth, pay) => {
      t = String(t || '').toLowerCase();
      if (want.includes(t) && usd > 0 && isFinite(usd) && (!out[t] || depth > out[t].depth)) out[t] = { usd, depth, pay: pay >= 0 ? pay : Infinity };
    };
    const get = async (list) => {
      const res = await fetch('https://api.dexscreener.com/tokens/v1/' + DS_CHAIN[chain] + '/' + list.join(','));
      if (!res.ok) throw new Error('prices returned HTTP ' + res.status);
      return res.json();
    };
    const ask = async (list) => {
      let pairs;
      try {
        pairs = await get(list).catch(() => new Promise((r) => setTimeout(r, 1000)).then(() => get(list)));
      } catch (e) {
        if (!errors) throw e;
        errors.push('Some dollar values are missing: ' + (e.message || e));
        return;
      }
      for (const pair of pairs) {
        const liq = pair.liquidity || {}, usd = parseFloat(pair.priceUsd), depth = liq.usd || 0;
        const other = usd / parseFloat(pair.priceNative);
        take((pair.baseToken || {}).address, usd, depth, liq.quote * other);
        take((pair.quoteToken || {}).address, other, depth, liq.base * usd);
      }
    };
    for (let i = 0; i < want.length; i += 30) await ask(want.slice(i, i + 30));
    if (want.length > 1) {
      const left = want.filter((t) => !out[t]).slice(0, MAX_SINGLES);
      for (let i = 0; i < left.length; i += 5) await Promise.all(left.slice(i, i + 5).map((t) => ask([t])));
    }
    return out;
  }

  /**
   * False when a holding is priced at more than twice what the token's deepest pool could pay for all
   * of it. On 2026-12-27 700 million of a new coin came to $8,946, and its pool held $12.
   */
  const believable = (price, amount) => !price || !(price.pay >= 0) || amount * price.usd <= 2 * price.pay;

  const MAX128 = 'f'.repeat(32).padStart(64, '0');

  /**
   * Fill in pool, price, holdings, dollar value and uncollected fees.
   *
   * The fees stored on a position are only updated when someone touches it, and are usually zero.
   * The true figure comes from asking the node what collect() would return. That is a simulated
   * read like every other call here: it needs no wallet, is never sent, and moves nothing.
   */
  async function enrich(chain, list, errors) {
    if (!list.length) return list;

    const tokens = [...new Set(list.flatMap((p) => [p.token0, p.token1]))];
    const first = await batchCall(chain, list.map((p) => ({
      to: p.factory,
      data: (p.slipstream ? SEL.getPoolSpacing : SEL.getPool) +
        padAddr(p.token0) + padAddr(p.token1) + padNum(p.poolKey)
    })).concat(tokens.map((t) => ({ to: t, data: SEL.decimals }))));

    list.forEach((p, i) => {
      const a = first[i] ? '0x' + word(first[i], 0).slice(24) : null;
      p.pool = a && !/^0x0+$/.test(a) ? a : null;
    });
    const dec = {};
    tokens.forEach((t, i) => {
      const h = first[list.length + i];
      dec[t] = h ? Number(toBig(word(h, 0))) : null;
    });

    const live = list.filter((p) => p.pool);
    const slots = await batchCall(chain, live.map((p) => ({ to: p.pool, data: SEL.slot0 })));
    const owed = await batchCall(chain, live.map((p) => ({
      to: p.manager, from: p.holder,
      data: SEL.collect + padNum(p.tokenId) + padAddr(p.holder) + MAX128 + MAX128
    })));
    const slip = live.filter((p) => p.slipstream);
    const fees = slip.length
      ? await batchCall(chain, slip.map((p) => ({ to: p.pool, data: SEL.fee }))) : [];
    slip.forEach((p, i) => { if (fees[i]) p.feeTier = Number(toBig(word(fees[i], 0))) / 10000; });

    const farmed = live.filter((p) => p.reward);
    const earned = farmed.length ? await batchCall(chain, farmed.map((p) => p.reward.call)) : [];
    farmed.forEach((p, i) => { p.rewards = earned[i] ? Number(toBig(word(earned[i], 0))) / 1e18 : null; });
    if (errors && farmed.some((p) => p.rewards === null)) errors.push('Some farm rewards could not be read.');

    const usd = await tokenPrices(chain, tokens, errors || []);
    const pay = {};
    for (const c of new Set(farmed.map((p) => p.reward.chain))) {
      pay[c] = await tokenPrices(c, farmed.filter((p) => p.reward.chain === c).map((p) => p.reward.address), errors || []);
    }

    /*
     * A token only its own pool will price is worth no more than the other side can pay for it. On
     * 2026-12-27 a position in a coin nobody trades came out at $249,976 this way, so what the pool
     * holds of the token that does have a price is read as well, and is the most it can count for.
     */
    const known = (t) => (usd[t] || {}).usd > 0;
    const lone = live.filter((p) => known(p.token0) !== known(p.token1));
    const paid = lone.length ? await batchCall(chain, lone.map((p) => ({
      to: known(p.token0) ? p.token0 : p.token1, data: SEL.balanceOf + padAddr(p.pool) }))) : [];
    lone.forEach((p, i) => {
      const t = known(p.token0) ? p.token0 : p.token1;
      p.canPay = paid[i] && dec[t] !== null ? Number(toBig(word(paid[i], 0))) / Math.pow(10, dec[t]) * usd[t].usd : 0;
    });

    live.forEach((p, i) => {
      if (!slots[i] || dec[p.token0] === null || dec[p.token1] === null) return;
      const h = holdings(p, toBig(word(slots[i], 0)), toInt24(word(slots[i], 1)),
        dec[p.token0], dec[p.token1]);
      if (!h) return;
      Object.assign(p, h);
      let $ = dollarPrices((usd[p.token0] || {}).usd, (usd[p.token1] || {}).usd, h.price);
      if ($ && p.canPay !== undefined &&
        (known(p.token0) ? h.amount1 * $.usd1 : h.amount0 * $.usd0) > p.canPay) $ = null;
      if (!believable(usd[p.token0], h.amount0) || !believable(usd[p.token1], h.amount1)) $ = null;
      p.usd0 = $ ? $.usd0 : null;
      p.usd1 = $ ? $.usd1 : null;
      p.valueUsd = $ ? h.amount0 * $.usd0 + h.amount1 * $.usd1 : null;
      p.fees0 = p.feesToFarm ? 0 : owed[i] ? Number(toBig(word(owed[i], 0))) / Math.pow(10, dec[p.token0]) : null;
      p.fees1 = p.feesToFarm ? 0 : owed[i] ? Number(toBig(word(owed[i], 1))) / Math.pow(10, dec[p.token1]) : null;
      p.feesUsd = $ && p.fees0 !== null ? p.fees0 * $.usd0 + p.fees1 * $.usd1 : null;
      if (p.reward) {
        p.rewardUsd = (pay[p.reward.chain][p.reward.address] || {}).usd || null;
        p.rewardsUsd = p.rewardUsd && p.rewards !== null ? p.rewards * p.rewardUsd : null;
      }
      // Out of range nothing is earned, and nothing is earned in a farm that has shut either.
      p.idle = !h.inRange || !!(p.staked && p.closed);
    });
    return list;
  }

  /* ------------------------------------------------ what you compete against - */

  /* Uniswap v4 keeps every pool in one contract; this one reads them. Each was checked against
   * its chain's PoolManager, the first six on 2026-12-25 and the rest on 2026-12-27. */
  const STATE_VIEW = {
    eth: '0x7ffe42c4a5deea5b0fec41c94c136cf115597227',
    base: '0xa3c0c9b65bad0b08107aa264b0f3db444b867a71',
    bsc: '0xd13dd3d6e93f276fafc9db9e6bb47c1180aee0c4',
    arbitrum: '0x76fd297e2d437cd7f76d50f01afe6160f86e9990',
    optimism: '0xc18a3169788f4f75a170290584eca6395c75ecdb',
    polygon_pos: '0x5ea1bd7974c8a611cbab0bdcafcb1d9cc9b3ba5a',
    unichain: '0x86e8631a016f9068c3f085faf484ee3f5fdee8f2',
    'world-chain': '0x51d394718bc09297262e368c1a481217fdeb71eb',
    'x-layer': '0x76fd297e2d437cd7f76d50f01afe6160f86e9990',
    ink: '0x76fd297e2d437cd7f76d50f01afe6160f86e9990',
    soneium: '0x76fd297e2d437cd7f76d50f01afe6160f86e9990',
    celo: '0xbc21f8720babf4b20d195ee5c6e99c52b76f2bfb',
    monad: '0x77395f3b2e73ae90843717371294fa97cc419d64',
    robinhood: '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b',
    arc: '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b',
    hyperevm: '0x1656326235cb9e34cb58cade53ae30789ab32a1a'
  };

  /**
   * Dollars of full-range liquidity that would be as deep as this pool is at its current price.
   *
   *   depth = 2 · L · √P, in dollars
   *
   * Fees are split by liquidity at the price, not by money in the pool. In a constant-product
   * pool those are the same thing. In a concentrated one most of the money is packed around the
   * price, so depth is several times the TVL, and dividing fees by TVL overstated what a deposit
   * earns by that multiple: 2 to 15 times on the five pools it was first measured on.
   *
   * @returns {usd, ratio} with ratio = depth / TVL, or null when it cannot be read
   */
  async function depth(pool) {
    const chain = pool.network;
    const v4 = /^0x[0-9a-f]{64}$/i.test(pool.address || '');
    if (!RPC[chain] || !(pool.basePriceInQuote > 0) || !(pool.basePriceUsd > 0)) return null;
    const addr = (id) => String(id || '').split('_').pop().toLowerCase();
    const base = addr(pool.baseTokenId), quote = addr(pool.quoteTokenId);
    if (!/^0x[0-9a-f]{40}$/.test(base) || !/^0x[0-9a-f]{40}$/.test(quote)) return null;

    if (v4 && !STATE_VIEW[chain]) return null;
    const id = v4 ? pool.address.slice(2) : '';
    const to = v4 ? STATE_VIEW[chain] : pool.address;
    const res = await batchCall(chain, [
      { to, data: v4 ? '0xfa6793d5' + id : '0x1a686502' },      // liquidity
      { to, data: v4 ? '0xc815641c' + id : SEL.slot0 },
      { to, data: v4 ? '0xc815641c' + id : '0xe76c01e4' },      // globalState, on Algebra pools
      { to: base, data: SEL.decimals },
      { to: quote, data: SEL.decimals }
    ]);
    const state = res[1] || res[2];
    if (!res[0] || !state) return null;
    const L = Number(toBig(word(res[0], 0)));
    const s = Number(toBig(word(state, 0))) / 2 ** 96;
    if (!(L > 0) || !(s > 0)) return null;

    const native = (a) => /^0x(0{40}|e{40})$/.test(a);
    const dec = (h, a) => h ? Number(toBig(word(h, 0))) : native(a) ? 18 : null;
    const b = { dec: dec(res[3], base), usd: pool.basePriceUsd };
    const q = { dec: dec(res[4], quote), usd: pool.basePriceUsd / pool.basePriceInQuote };
    if (b.dec === null || q.dec === null) return null;

    // The pair's order inside the contract is whichever one reproduces the price we already have.
    // If neither does, this is not the pool it was taken for, and no figure is better than that.
    const fits = (t0, t1, want) => Math.abs(s * s * Math.pow(10, t0.dec - t1.dec) / want - 1) < 0.1;
    const t1 = fits(b, q, pool.basePriceInQuote) ? q : fits(q, b, 1 / pool.basePriceInQuote) ? b : null;
    if (!t1) return null;
    const usd = 2 * L * s / Math.pow(10, t1.dec) * t1.usd;
    return { usd, ratio: pool.tvlUsd > 0 ? usd / pool.tvlUsd : null };
  }

  /** depth(), or null if it fails or takes longer than a reader should wait for it. */
  function tryDepth(pool, ms = 8000) {
    return Promise.race([depth(pool).catch(() => null), new Promise((r) => setTimeout(() => r(null), ms))]);
  }

  /*
   * Aero sets its fee by contract, all day long. On 2026-12-27 a WETH/USDC pool named "0.05%"
   * charged between 0.010% and 0.031% within one day, and one named "0.7%" charged 0.06%. The
   * indexers repeat the name or an old reading, and every fee figure scales with it.
   */
  const FEE = { now: '0xddca3f43', unstaked: '0xb64cc67b', factory: '0xc45a0155', stable: '0x22be3de1',
    of: '0xcc56b2c5', number: '0x42cbb15c', time: '0x0f28c97d' };
  // Chains whose public nodes, both of them, answer about yesterday (checked 2026-12-27).
  const REMEMBERS = ['base', 'ink'];
  const CLOCK = '0xca11bde05977b3631167028862be2a173976ca11';
  const setsOwnFee = (pool) => !!RPC[pool.network] && /^(aero|aerodrome|velodrome)-/i.test(pool.dexId || '') &&
    /^0x[0-9a-f]{40}$/i.test(pool.address || '');

  /**
   * What Aero, Aerodrome and Velodrome pools really charge, read from their contracts.
   * @param pools on one chain
   * @param samples how many moments of the last day to average, where the node remembers them
   * @returns one {fee, now, low, high, samples, lpShare} a pool, percentages, or null if not read
   */
  async function liveFees(pools, samples = 24) {
    const out = pools.map(() => null);
    const mine = pools.map((p, i) => ({ p, i })).filter((x) => setsOwnFee(x.p));
    if (!mine.length) return out;
    const chain = mine[0].p.network;
    const read = (h) => (h ? Number(toBig(word(h, 0))) : null);
    const sane = (v) => v !== null && v > 0 && v <= 10;
    const first = await batchCall(chain, mine.flatMap(({ p }) => [FEE.now, FEE.unstaked, FEE.factory, FEE.stable]
      .map((data) => ({ to: p.address, data }))).concat([{ to: CLOCK, data: FEE.number }, { to: CLOCK, data: FEE.time }]));

    const ranged = [], pairs = [];
    mine.forEach(({ p, i }, k) => {
      const [now, unstaked, factory, stable] = first.slice(k * 4, k * 4 + 4);
      const fee = read(now) === null ? null : read(now) / 1e4;
      if (sane(fee)) {
        const cut = read(unstaked);
        out[i] = { fee, now: fee, low: fee, high: fee, samples: 1, lpShare: cut !== null && cut <= 1e6 ? 1 - cut / 1e6 : null };
        ranged.push({ to: p.address, i });
      } else if (factory && stable) {
        pairs.push({ i, to: '0x' + word(factory, 0).slice(24), data: FEE.of + p.address.slice(2).toLowerCase().padStart(64, '0') + word(stable, 0) });
      }
    });

    // Neither step below may lose what is already known.
    if (pairs.length) {
      const got = await batchCall(chain, pairs).catch(() => []);
      pairs.forEach((x, k) => {
        const fee = got[k] ? read(got[k]) / 100 : null;
        if (sane(fee)) out[x.i] = { fee, now: fee, low: fee, high: fee, samples: 1, lpShare: null };
      });
    }
    const n = read(first[mine.length * 4]), t = read(first[mine.length * 4 + 1]);
    if (!ranged.length || samples < 2 || !REMEMBERS.includes(chain) || !n || !t) return out;
    try {
      const BACK = 5000, at = (b) => '0x' + Math.round(b).toString(16);
      const then = read((await batchCall(chain, [{ to: CLOCK, data: FEE.time, block: at(n - BACK) }]))[0]);
      const step = 86400 / samples / ((t - then) / BACK);
      if (!then || !(step > 0) || !Number.isFinite(step) || n - step * samples < 1) return out;
      const got = await batchCall(chain, ranged.flatMap(({ to }) =>
        Array.from({ length: samples - 1 }, (_, k) => ({ to, data: FEE.now, block: at(n - step * (k + 1)) }))));
      ranged.forEach(({ i }, k) => {
        const seen = got.slice(k * (samples - 1), (k + 1) * (samples - 1)).map((h) => (h ? read(h) / 1e4 : null))
          .filter(sane).concat(out[i].now);
        // Half the day missing is not an average of the day.
        if (seen.length < samples / 2) return;
        const low = Math.min(...seen), high = Math.max(...seen);
        Object.assign(out[i], { samples: seen.length, low, high,
          fee: low === high ? low : Number((seen.reduce((a, b) => a + b, 0) / seen.length).toPrecision(3)) });
      });
    } catch (e) { /* the fee right now still stands */ }
    return out;
  }

  /** Attach the live fee to pools, or leave them alone if it fails or takes too long. */
  async function tryFees(pools, samples, ms = 8000) {
    const got = await Promise.race([liveFees(pools, samples).catch(() => null), new Promise((r) => setTimeout(() => r(null), ms))]);
    pools.forEach((p, i) => { if (got && got[i]) p.live = got[i]; });
  }

  /**
   * One chain's concentrated positions, named and priced.
   * Whatever was read survives a later step failing: an unpriced position is still a position.
   */
  async function readChain(chain, owner) {
    const errors = [];
    let all = [];
    const v4 = LP.v4 ? LP.v4.readChain(chain, owner) : { positions: [], truncated: [], untraced: [], errors: [] };
    try { all = await scanConcentrated(chain, owner, null, errors); }
    catch (e) { errors.push(e.message || String(e)); }
    if (LP.tokens) {
      try { all = all.concat(await scanFarms(chain, owner, (await farms()).chains[chain] || [])); }
      catch (e) { errors.push('Aero farms could not be read: ' + (e.message || e)); }
    }
    const live = all.filter((p) => p.kind === 'concentrated');
    try { await enrich(chain, live, errors); }
    catch (e) { errors.push('Values could not be read: ' + (e.message || e)); }
    const four = await v4;
    live.push(...four.positions);
    if (live.length) await nameTokens(chain, live).catch(() => {});
    return { chain, positions: live, truncated: all.filter((p) => p.kind === 'truncated').concat(four.truncated),
      untraced: four.untraced, errors: errors.concat(four.errors) };
  }

  /** Every chain at once. They are different servers, so none of them waits for another. */
  async function scanAll(owner, onProgress) {
    let done = 0;
    const list = Object.keys(RPC);
    const per = await Promise.all(list.map(async (c) => {
      const r = await readChain(c, owner);
      if (onProgress) onProgress('Read ' + (++done) + ' of ' + list.length + ' chains…');
      return r;
    }));
    return {
      at: Date.now(),
      positions: per.flatMap((r) => r.positions),
      truncated: per.flatMap((r) => r.truncated),
      untraced: per.flatMap((r) => r.untraced),
      errors: per.flatMap((r) => r.errors.map((message) => ({ chain: r.chain, message })))
    };
  }

  async function nameTokens(chain, live) {
    const syms = await resolveSymbols(chain, live.flatMap((p) => [p.token0, p.token1]));
    // Uniswap v4 trades the chain's own coin itself, under address zero.
    if (LP.tokens) syms['0x' + '0'.repeat(40)] = LP.tokens.NATIVE[chain].symbol;
    for (const p of live) {
      p.symbol0 = syms[p.token0.toLowerCase()];
      p.symbol1 = syms[p.token1.toLowerCase()];
      p.pair = p.symbol0 + ' / ' + p.symbol1;
    }
  }

  /* ----------------------------------------------- constant-product balances - */

  /*
   * Candidate pools for the LP-token sweep, from GeckoTerminal.
   *
   * DefiLlama identifies a pool by a UUID and never gives its on-chain address, so its universe
   * cannot be used here however convenient that would have been. GeckoTerminal returns real
   * addresses, twenty to a page, so a scan takes a few pages and caches them for the session.
   *
   * The 42-character filter is not pedantry: Uniswap v4 pools are identified by a 66-character
   * pool id rather than a contract address, and calling balanceOf on one is meaningless.
   */
  const poolCache = new Map();

  /*
   * Only a complete sweep is remembered.
   *
   * This used to cache whatever it had managed to fetch when a page failed, which turned one
   * rate-limited request into a permanently narrower search: every later scan of that chain
   * reused the short list, checked a third of the pools, and said nothing about why. It is
   * exactly the mistake the symbol cache made further down -- remember successes, never
   * failures -- so it gets the same rule, and a partial page now says so out loud instead of
   * quietly shrinking the search.
   */
  async function candidatePools(chain, pages = 3, errors) {
    if (poolCache.has(chain)) return poolCache.get(chain);
    const out = [];
    let complete = true;
    for (let page = 1; page <= pages; page++) {
      try {
        const res = await fetch('https://api.geckoterminal.com/api/v2/networks/' +
          encodeURIComponent(chain) + '/pools?page=' + page + '&sort=h24_volume_usd_desc',
          { headers: { accept: 'application/json' } });
        if (!res.ok) {
          complete = false;
          if (errors) {
            errors.push('The pool list stopped at page ' + page + ' (HTTP ' + res.status +
              '), so the LP sweep covered fewer pools than usual.');
          }
          break;
        }
        const j = await res.json();
        for (const r of (j.data || [])) {
          const a = r.attributes || {};
          // Only real ERC-20 contracts; a v4 pool id is 66 characters and has no balanceOf.
          if (typeof a.address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a.address)) {
            out.push({ address: a.address, name: a.name, tvlUsd: parseFloat(a.reserve_in_usd) || 0 });
          }
        }
      } catch (e) {
        /*
         * GeckoTerminal sends no CORS header on a rejected request, so the browser rejects the
         * fetch outright and the 429 never arrives as a status. An opaque failure here is
         * therefore the rate limit far more often than it is the network.
         */
        complete = false;
        if (errors) {
          errors.push('The pool list could not be read past page ' + page +
            ', which is usually the data provider\'s rate limit. The LP sweep covered fewer ' +
            'pools than usual; try again in a minute for the full set.');
        }
        break;
      }
      /*
       * Spacing, not a rate. Measured against the live endpoint, three to five requests get
       * through from a rested start and the gap between them barely matters, so this delay is
       * not what keeps the scan inside the limit -- using few pages is. It is kept so a scan
       * does not fire its pages as one burst.
       */
      await new Promise((r) => setTimeout(r, 1100));
    }
    if (complete) poolCache.set(chain, out);
    return out;
  }

  /**
   * LP token balances across the busiest pools on the chain.
   *
   * There is no index of "which pools does this address hold", so this checks candidates and
   * reports how many it checked. A position in a pool outside the busiest few dozen will not be
   * found, which the UI says rather than implying the list is complete.
   */
  async function scanLpTokens(chain, owner, onProgress, errors) {
    const candidates = await candidatePools(chain, 3, errors);
    if (!candidates.length) return { found: [], checked: 0 };

    if (onProgress) onProgress('Checking ' + candidates.length + ' pools for LP tokens…');
    const results = await batchCall(chain,
      candidates.map((p) => ({ to: p.address, data: SEL.balanceOf + padAddr(owner) })));

    const found = [];
    results.forEach((hex, i) => {
      if (!hex) return;                       // reverted: a concentrated pool, not an LP token
      const bal = toBig(word(hex, 0));
      if (bal === 0n) return;
      const p = candidates[i];
      found.push({ kind: 'lp-token', chain, pool: p.address, symbol: p.name,
                   balance: bal.toString(), tvlUsd: p.tvlUsd });
    });

    // Your share of the supply is your share of the pool.
    if (found.length) {
      const supply = await batchCall(chain, found.map((p) => ({ to: p.pool, data: SEL.totalSupply })));
      found.forEach((p, i) => {
        const total = supply[i] ? Number(toBig(word(supply[i], 0))) : 0;
        p.valueUsd = total > 0 ? (Number(p.balance) / total) * p.tvlUsd : null;
      });
    }
    return { found, checked: candidates.length };
  }

  /* ---------------------------------------------------------------- symbols */

  const symbolCache = new Map();

  /**
   * Resolve token symbols, because a position list of raw addresses is unreadable.
   *
   * symbol() returns a string, which ABI-encodes as offset + length + data. A handful of older
   * tokens (MKR among them) declare it as bytes32 instead and return the characters padded in
   * one word, so both shapes are decoded; anything else falls back to a short address.
   */
  async function resolveSymbols(chain, addresses) {
    const want = [...new Set(addresses.map((a) => String(a).toLowerCase()))]
      .filter((a) => /^0x[0-9a-f]{40}$/.test(a) && !symbolCache.has(chain + ':' + a));
    if (want.length) {
      let res = [];
      try {
        res = await batchCall(chain, want.map((a) => ({ to: a, data: '0x95d89b41' })));
      } catch (e) { res = want.map(() => null); }

      /*
       * Only a real symbol is remembered. Caching the address fallback would make one
       * transient failure permanent: the scan rate-limits on the symbol batch, every token
       * gets memoised as "0x4200...0006", and the filter above then skips re-resolving them
       * for the rest of the session. The list looked broken long after the cause had passed.
       */
      want.forEach((addr, i) => {
        const sym = decodeSymbol(res[i]);
        if (sym) symbolCache.set(chain + ':' + addr, sym);
      });
    }
    const out = {};
    for (const a of addresses) {
      const k = chain + ':' + String(a).toLowerCase();
      out[String(a).toLowerCase()] = symbolCache.get(k) || shortAddr(a);
    }
    return out;
  }

  const shortAddr = (a) => String(a).slice(0, 6) + '…' + String(a).slice(-4);

  function decodeSymbol(hex) {
    if (!hex || hex.length < 66) return null;
    const body = hex.slice(2);
    try {
      // Standard string: first word is the offset, then length, then the bytes.
      const offset = Number(BigInt('0x' + body.slice(0, 64)));
      if (offset === 32 && body.length >= 128) {
        const len = Number(BigInt('0x' + body.slice(64, 128)));
        if (len > 0 && len <= 32) {
          const chars = body.slice(128, 128 + len * 2);
          const s = hexToUtf8(chars);
          if (s) return s;
        }
      }
      // bytes32: the characters sit in the first word, right-padded with zeros.
      const s32 = hexToUtf8(body.slice(0, 64).replace(/(00)+$/, ''));
      return s32 || null;
    } catch (e) { return null; }
  }

  function hexToUtf8(h) {
    if (!h) return null;
    // Plenty of BSC tokens are named in Chinese, so this is UTF-8 and not ASCII. Invisible and
    // direction-changing characters are refused, since their only use in a ticker is disguise.
    let s;
    try { s = decodeURIComponent(h.replace(/00/g, (m, i) => (i % 2 ? m : '')).replace(/(..)/g, '%$1')); }
    catch (e) { return null; }
    return /[\p{C}\uFFFD]/u.test(s) ? null : s.trim() || null;
  }

  /* -------------------------------------------------------------------- scan */

  /**
   * Everything findable for one address on one chain.
   * @returns { positions, truncated, lpChecked, chain, errors }
   */
  async function scan(chain, owner, onProgress) {
    const errors = [];
    let concentrated = [];
    let lp = { found: [], checked: 0 };

    try {
      concentrated = await scanConcentrated(chain, owner, onProgress, errors);
    } catch (e) { errors.push('Concentrated positions: ' + (e.message || e)); }

    try {
      lp = await scanLpTokens(chain, owner, onProgress, errors);
    } catch (e) { errors.push('LP tokens: ' + (e.message || e)); }

    // Name the tokens, so the list reads as pairs rather than as hex.
    const live = concentrated.filter((p) => p.kind === 'concentrated');
    if (live.length) {
      try {
        if (onProgress) onProgress('Naming tokens…');
        await nameTokens(chain, live);
      } catch (e) { /* unnamed positions are still worth showing */ }
    }

    const truncated = concentrated.filter((p) => p.kind === 'truncated');
    return {
      chain,
      positions: concentrated.filter((p) => p.kind !== 'truncated').concat(lp.found),
      truncated,
      lpChecked: lp.checked,
      errors
    };
  }

  const chains = () => Object.keys(RPC);

  return { BACKUP, scan, scanAll, batchCall, batchOnce, believable, tokenPrices, depth, tryDepth, liveFees, tryFees, STATE_VIEW, readChain, enrich, holdings, dollarPrices, holders, FARMS, scanConcentrated, scanFarms, scanLpTokens, candidatePools, resolveSymbols, decodeSymbol, chains, RPC, MANAGERS,
           MAX_NFTS, MAX_POOLS, _enc: { padAddr, padNum, word, toInt24, toBig } };
})();
