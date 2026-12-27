/*
 * Where the swap fee comes from, and how much of it an LP actually keeps.
 *
 * The OTS notes make the point explicitly: "Don't always trust the frontend, try to find
 * out how the protocol is calculating APY." Two things get conflated on DEX front-ends:
 *   1. the swap fee the trader pays, and
 *   2. the share of that fee that reaches the liquidity provider.
 * We track them separately and always say which numbers we assumed.
 */
window.LP = window.LP || {};

LP.fees = (function () {
  /*
   * lpShare = fraction of the swap fee that accrues to the LP.
   * Anything below 1.0 means part of the fee is diverted (protocol treasury, veToken
   * voters, buybacks). These splits change by governance vote, so they are labelled
   * "assumed" and are editable in the UI.
   */
  const PROFILES = [
    {
      test: /uniswap.*v4/i,
      label: 'Uniswap v4', type: 'cl', fee: null, lpShare: 1.0,
      note: 'v4 hooks can add their own fees on top of the pool fee.'
    },
    { test: /uniswap.*v3/i, label: 'Uniswap v3', type: 'cl', fee: null, lpShare: 1.0 },
    { test: /uniswap.*v2|uniswap_v2/i, label: 'Uniswap v2', type: 'cpmm', fee: 0.30, lpShare: 1.0 },
    {
      test: /pancakeswap.*v3/i,
      label: 'PancakeSwap v3', type: 'cl', fee: null, lpShare: 0.68,
      note: 'Pancake splits the swap fee between LPs, treasury and CAKE buyback; the LP share varies by fee tier.'
    },
    {
      test: /pancakeswap/i,
      label: 'PancakeSwap v2', type: 'cpmm', fee: 0.25, lpShare: 0.68,
      note: 'Of the 0.25% fee, roughly 0.17% reaches LPs — the rest goes to treasury and buyback.'
    },
    {
      test: /sushiswap.*v3/i, label: 'SushiSwap v3', type: 'cl', fee: null, lpShare: 1.0
    },
    {
      test: /sushiswap/i,
      label: 'SushiSwap v2', type: 'cpmm', fee: 0.30, lpShare: 0.833,
      note: 'Historically 0.25% to LPs and 0.05% to xSUSHI stakers.'
    },
    {
      test: /curve/i,
      label: 'Curve', type: 'stable', fee: 0.04, lpShare: 0.50,
      note: 'Curve fees vary per pool (often 0.01%–0.4%) and roughly half is taken as an admin fee for veCRV. Check the pool page and correct the fee if needed.'
    },
    {
      test: /balancer/i,
      label: 'Balancer', type: 'weighted', fee: null, lpShare: 0.50,
      note: 'Balancer swap fees are set per pool and a protocol cut (often 50%) is taken. Weighted pools (80/20 etc.) also have a different IL profile than the 50/50 maths used here.'
    },
    /*
     * Aero, and the two exchanges it replaced on 22 October 2026. Someone who has not staked keeps
     * the swap fee, less a cut that every pool answers for itself as unstakedFee(): 5% on Base, OP
     * Mainnet, Ink and Arc, nothing on Ethereum, Arbitrum, Robinhood Chain or any of the old pools
     * (read on 2026-12-27).
     * Staking hands all of the fee over in return for AERO, and the old farms no longer pay any.
     */
    { test: /aero-slipstream(-(base|optimism|ink|arc))?$/i, label: 'Aero', type: 'cl', fee: null, lpShare: 0.95,
      note: 'These figures are for a position you do not stake: it keeps 95% of the swap fee on Base, OP Mainnet, Ink and Arc, and all of it elsewhere. A staked position gives up the fee and is paid in AERO instead, which is not counted here.' },
    { test: /aero-slipstream/i, label: 'Aero', type: 'cl', fee: null, lpShare: 1.0,
      note: 'These figures are for a position you do not stake. A staked one gives up the swap fee and is paid in AERO instead, which is not counted here.' },
    { test: /^aero-(volatile|stable|basic|v\d)/i, label: 'Aero', type: 'cpmm', fee: null, lpShare: 1.0,
      note: 'These figures are for a deposit you do not stake. A staked one gives up the swap fee and is paid in AERO instead, which is not counted here.' },
    { test: /(aerodrome|velodrome).*(slipstream|cl|v3)/i, label: 'Aerodrome or Velodrome', type: 'cl', fee: null, lpShare: 1.0,
      note: 'This exchange became Aero on 22 October 2026. Its old pools still trade and still pay swap fees, but their farms have closed: a position left staked here earns nothing.' },
    { test: /aerodrome|velodrome/i, label: 'Aerodrome or Velodrome', type: 'cpmm', fee: 0.30, lpShare: 1.0,
      note: 'This exchange became Aero on 22 October 2026. Its old pools still trade and still pay swap fees, but their farms have closed: a deposit left staked here earns nothing.' },
    {
      // Slipstream forks and other CL pools on ve(3,3) exchanges are concentrated-liquidity pools that
      // still route fees to voters, so they need the range maths but a zero LP fee share.
      // Thena's Fusion and Integral are Algebra concentrated pools, not the v1 CPMM, and
      // were falling through to the ve(3,3) CPMM profile below.
      /*
       * The brand and the "cl" marker are not always adjacent. shadow-exchange-clmm put a whole
       * segment between them, missed this test, and was caught by the ve(3,3) CPMM profile
       * below on its brand prefix alone -- so a pool that says CLMM in its own name was given
       * full-range impermanent-loss maths and no range analysis at all. That is the wrong
       * model rather than an imprecise one, which is why the gap between the two is now allowed
       * to contain something.
       */
      test: /slipstream|thena[-_]?(fusion|integral)|(thena|ramses|shadow|blackhole|etherex|equalizer)[-_][a-z0-9]*[-_]?(clmm|clamm|cl|v3)([-_]|$)/i,
      label: 've(3,3) concentrated pool', type: 'cl', fee: null, lpShare: 0.0,
      veModel: true,
      note: 'This is a concentrated-liquidity pool on a ve(3,3) DEX: swap fees go to veToken voters, not to LPs. LP return comes from token emissions instead, so the fee APR below reads ~0 by design. The range analysis still applies — going out of range still stops your emissions.'
    },
    {
      test: /solidly|thena|ramses|equalizer|shadow-exchange/i,
      label: 've(3,3) DEX', type: 'cpmm', fee: 0.30, lpShare: 0.0,
      veModel: true,
      note: 'On ve(3,3) DEXes the swap fees are paid to veToken voters, not to LPs — LP return comes from token emissions instead. Fee APR here will read ~0 by design; the real yield is emissions, which this tool does not measure.'
    },
    {
      test: /raydium.*clmm|raydium.*cpmm/i, label: 'Raydium CLMM', type: 'cl', fee: null, lpShare: 0.84
    },
    {
      test: /raydium/i,
      label: 'Raydium AMM', type: 'cpmm', fee: 0.25, lpShare: 0.88,
      note: '0.22% of the 0.25% fee goes to LPs, 0.03% to RAY buyback.'
    },
    { test: /orca|whirlpool/i, label: 'Orca Whirlpools', type: 'cl', fee: null, lpShare: 0.87 },
    {
      test: /meteora/i,
      label: 'Meteora DLMM', type: 'cl', fee: null, lpShare: 0.80,
      note: 'DLMM uses a dynamic fee that rises with volatility, so a single fee number is only a rough average.'
    },
    {
      test: /camelot|algebra|quickswap.*v3|swapsicle/i,
      label: 'Algebra dynamic-fee DEX', type: 'cl', fee: null, lpShare: 1.0,
      note: 'This DEX uses a dynamic fee that changes with volatility — treat the fee figure as an average.'
    },
    {
      test: /trader_joe|traderjoe|lfj/i,
      label: 'Trader Joe Liquidity Book', type: 'cl', fee: null, lpShare: 1.0,
      note: 'Liquidity Book charges a base fee plus a variable fee that scales with volatility.'
    },
    {
      test: /maverick/i, label: 'Maverick', type: 'cl', fee: null, lpShare: 1.0,
      note: 'Maverick pools move their liquidity automatically; static range maths does not fully apply.'
    },
    {
      test: /pendle/i,
      label: 'Pendle', type: 'pendle', fee: null, lpShare: 1.0,
      note: 'This is a Pendle PT/asset pool. Its AMM prices fixed yield, not spot, so the constant-product IL maths below does not describe it. Pendle LP risk is closer to "PT drifts to par by expiry" than to conventional IL.'
    },
    { test: /fluid/i, label: 'Fluid DEX', type: 'cl', fee: null, lpShare: 1.0 },

    /*
     * Added after auditing our coverage against every project DefiLlama tracks. Measured on
     * genuine AMM pools only -- two-sided and IL-bearing, so a lending market having no swap-fee
     * profile is correct rather than a gap -- 26 profiles covered 72% of AMM TVL and 144
     * projects covered none of it. These close the largest real DEXes in that tail.
     *
     * Where the exact fee or protocol cut is not something we can state confidently, fee stays
     * null so it is read from the API or the pool name instead of being invented here.
     */

    // QuickSwap v2 ships as "quickswap-dex"; only its v3 matched, via the Algebra entry above.
    { test: /quickswap/i, label: 'QuickSwap v2', type: 'cpmm', fee: 0.30, lpShare: 1.0,
      note: 'A protocol cut may apply; check the pool page if the fee matters to your sizing.' },
    { test: /vvs-/i, label: 'VVS Finance', type: 'cpmm', fee: 0.30, lpShare: 1.0,
      note: 'Uniswap v2-style AMM on Cronos. Part of the swap fee may go to the protocol.' },
    { test: /minswap/i, label: 'Minswap', type: 'cpmm', fee: 0.30, lpShare: 1.0 },
    { test: /ston\.?fi/i, label: 'STON.fi', type: 'cpmm', fee: null, lpShare: 1.0 },
    { test: /cetus/i, label: 'Cetus CLMM', type: 'cl', fee: null, lpShare: 1.0 },
    { test: /ekubo/i, label: 'Ekubo', type: 'cl', fee: null, lpShare: 1.0 },
    { test: /kamino-liquidity/i, label: 'Kamino Liquidity', type: 'cl', fee: null, lpShare: 1.0,
      note: 'Kamino vaults manage a concentrated range for you, so the range analysis describes the vault’s position rather than one you chose.' },
    { test: /project-x|nest-cl/i, label: 'Hyperliquid concentrated DEX', type: 'cl', fee: null, lpShare: 1.0 },
    { test: /sparkdex/i, label: 'SparkDEX', type: 'cl', fee: null, lpShare: 1.0 },
    { test: /hyperswap/i, label: 'HyperSwap', type: 'cl', fee: null, lpShare: 1.0 },

    /*
     * Base and BSC specifically. Measured against the live dataset: these were the projects
     * holding real two-sided TVL on those two chains with no profile of their own. Where a fee
     * is not something I can state confidently it stays null and is read from the API or the
     * pool name instead of being invented.
     */
    { test: /wombat/i, label: 'Wombat Exchange', type: 'stable', fee: null, lpShare: 1.0,
      note: 'A single-sided stableswap: deposits are one token and the pool rebalances, so the ' +
        '50/50 constant-product impermanent loss used here does not describe it.' },
    { test: /biswap/i, label: 'Biswap', type: 'cpmm', fee: 0.10, lpShare: 1.0 },
    { test: /baseswap/i, label: 'BaseSwap', type: 'cpmm', fee: 0.30, lpShare: 1.0 },
    // Hyphenation: the yields data calls these alien-base-v3 / alien-base, so a bare
    // /alienbase/ matched neither. v3 is a concentrated fork and needs the range maths.
    { test: /alien[-_]?base.*v3/i, label: 'AlienBase v3', type: 'cl', fee: null, lpShare: 1.0 },
    { test: /alien[-_]?base/i, label: 'AlienBase', type: 'cpmm', fee: 0.30, lpShare: 1.0 },
    { test: /apeswap/i, label: 'ApeSwap', type: 'cpmm', fee: 0.20, lpShare: 1.0 },
    { test: /mdex/i, label: 'MDEX', type: 'cpmm', fee: 0.30, lpShare: 1.0 },
    { test: /nomiswap/i, label: 'Nomiswap', type: 'cpmm', fee: 0.10, lpShare: 1.0 },
    { test: /squadswap/i, label: 'SquadSwap', type: 'cpmm', fee: null, lpShare: 1.0 },
    { test: /goose-?finance/i, label: 'Goose Finance', type: 'cpmm', fee: 0.20, lpShare: 1.0 },
    { test: /velocimeter/i, label: 'Velocimeter', type: 'cpmm', fee: null, lpShare: 0.0,
      veModel: true,
      note: 'A ve(3,3) DEX: swap fees go to veToken voters rather than to LPs, so the fee APR ' +
        'reads near zero by design and the real return is emissions.' },
    { test: /kyberswap/i, label: 'KyberSwap Elastic', type: 'cl', fee: null, lpShare: 1.0 },
    { test: /pharaoh/i, label: 'Pharaoh', type: 'cl', fee: null, lpShare: 0.0, veModel: true,
      note: 'A ve(3,3) concentrated DEX: swap fees go to veToken voters rather than to LPs, so the fee APR reads near zero by design and the real return is emissions.' },
    { test: /osmosis/i, label: 'Osmosis', type: 'weighted', fee: null, lpShare: 1.0,
      note: 'Osmosis pools can be weighted or stableswap and set their own fee, so the 50/50 constant-product IL used here is an approximation.' },
    { test: /hydration/i, label: 'Hydration omnipool', type: 'other', fee: null, lpShare: 1.0,
      note: 'Hydration uses a single omnipool rather than token pairs, so pairwise IL does not describe it.' },

    /*
     * Not AMMs, but they appear in pool lists marked two-sided with IL risk, which would
     * otherwise run the constant-product maths over something it does not describe. Typing them
     * 'other' is the same move the Pendle entry makes: say what it is, and decline to pretend.
     */
    { test: /gmx.*(v2|solana)|gm-pool/i, label: 'GMX GM pool', type: 'other', fee: null, lpShare: 1.0,
      note: 'A GM pool backs perpetual traders rather than spot swaps. Its return is trader PnL plus borrow fees, and its risk is being the counterparty to those traders — not impermanent loss.' },
    { test: /beefy|convex|stake-dao|yearn/i, label: 'Yield aggregator vault', type: 'other', fee: null, lpShare: 1.0,
      note: 'This is a vault wrapping someone else’s LP position, usually on Curve or a major DEX. Analyse the underlying pool for the fee and IL picture; the vault adds its own fee and auto-compounding on top.' },
    { test: /dodo/i, label: 'DODO PMM', type: 'other', fee: null, lpShare: 1.0 },
    { test: /pumpswap|pump-fun|four-meme|moonshot/i,
      label: 'Memecoin launchpad AMM', type: 'cpmm', fee: null, lpShare: 0.80,
      note: 'Launchpad pools are usually short-lived and dominated by one volatile token.' },

    /*
     * Last resort, and deliberately last: a protocol that states its own shape.
     *
     * This is NOT the version-number rule, which was tried and measured. Predicting the type
     * from a v2/v3/v4 suffix reproduced only three quarters of the hand-verified profiles --
     * camelot-v2 and hyperswap-v2 are concentrated, solidly-v3 and shapeswap-v3 are not -- so
     * one pool in four would have been given the wrong model. It was not shipped.
     *
     * An explicit marker is different in kind. "clmm", "clamm", "dlmm" and a bare "cl" segment
     * are the protocol asserting concentrated liquidity in its own identifier rather than
     * leaving it to be guessed from a version number, and every slug in the dataset that makes
     * that assertion and also has a hand-verified profile is concentrated, with no
     * counterexamples. That is the evidence this entry rests on, and it is why it sits at the
     * bottom of the list where it can only catch what nothing better has claimed.
     *
     * It is still a reading of a name, so it is marked inferred and says so on the page.
     */
    { test: /clmm|clamm|concentrated|dlmm|liquidity[-_]?book|(^|[-_])cl([-_]|$)/i,
      label: 'Concentrated-liquidity pool', type: 'cl', fee: null, lpShare: 1.0,
      inferred: true,
      note: 'This DEX is not in the fee table, so the pool type was read from its name, which states concentrated liquidity. The range maths below therefore applies, but the fee split is assumed to be the whole swap fee — if this DEX diverts part of it to a treasury or to voters, the fee APR here is too high.' }
  ];

  const V3_TIERS = [0.01, 0.05, 0.30, 1.00];

  /** Pull "0.05%" out of a GeckoTerminal pool name like "WETH / USDC 0.05%". */
  function feeFromName(name) {
    if (!name) return null;
    const m = String(name).match(/(\d+(?:\.\d+)?)\s*%/);
    if (!m) return null;
    const v = parseFloat(m[1]);
    return Number.isFinite(v) && v > 0 && v <= 10 ? v : null;
  }

  function profileFor(dexId) {
    const id = String(dexId || '');
    for (const p of PROFILES) if (p.test.test(id)) return p;
    return { label: id || 'Unknown DEX', type: 'unknown', fee: null, lpShare: 1.0 };
  }

  /**
   * Resolve the fee for a pool.
   * @returns {{fee:number, lpShare:number, confidence:'live'|'api'|'name'|'known'|'assumed',
   *            profile:object, type:string, notes:string[]}}
   */
  function resolve(pool) {
    const profile = profileFor(pool.dexId);
    const notes = [];
    if (profile.note) notes.push(profile.note);

    const live = pool.live || null;
    let fee = live ? live.fee : LP.util.num(pool.feePercent);
    let confidence = live ? 'live' : 'api';
    if (live && live.samples > 1 && live.high > live.low) {
      notes.push('This pool changes its fee through the day. ' + LP.util.fee(live.fee) + ' is the average of ' +
        live.samples + ' readings over the last 24 hours, which ran from ' + LP.util.fee(live.low) + ' to ' +
        LP.util.fee(live.high) + '. It is ' + LP.util.fee(live.now) + ' now. Older days are worked out at the same average.');
    } else if (live && live.samples > 1) {
      notes.push('This exchange can change its fees, but this pool charged ' + LP.util.fee(live.fee) + ' all through the last 24 hours.');
    } else if (live) {
      notes.push('Read from the exchange\'s contract just now. This exchange can change its fees at any time, so check it again before a large deposit.');
    }

    if (fee === null || fee <= 0) {
      fee = feeFromName(pool.name);
      confidence = fee !== null ? 'name' : null;
    }
    if (fee === null) {
      fee = profile.fee;
      confidence = fee !== null ? 'known' : null;
    }
    if (fee === null) {
      // Last resort: the most common fee tier, clearly flagged.
      fee = 0.30;
      confidence = 'assumed';
      notes.push(
        'The data source did not expose this pool\'s swap fee, so 0.30% is assumed. ' +
        'Check the pool page and correct it — fee APR scales linearly with this number.'
      );
    }

    /*
     * Pool type. GeckoTerminal only populates pool_fee_percentage for concentrated-liquidity
     * pools (it is null for v2, Curve and Balancer pools), so an API-sourced fee is good
     * evidence of a CL pool when the DEX itself isn't in the table above.
     */
    let type = profile.type;
    let typeConfidence = profile.type === 'unknown' ? 'inferred' :
                         (profile.inferred ? 'named' : 'known');
    if (type === 'unknown') {
      type = confidence === 'api' || fee <= 0.06 ? 'cl' : 'cpmm';
      /*
       * Say so. The type decides which model runs -- full-range impermanent loss against range
       * maths -- so an unrecognised DEX is a bigger thing to be quiet about than an unknown
       * fee, which at least arrives with a confidence label of its own.
       */
      notes.push('This DEX is not in the fee table. The pool was treated as ' +
        (type === 'cl' ? 'concentrated liquidity' : 'a full-range constant-product pool') +
        ', inferred from ' + (confidence === 'api'
          ? 'the data source exposing a pool fee, which it only does for concentrated pools'
          : 'a swap fee of ' + fee + '%') +
        '. If that is wrong, every number below is answering the wrong question.');
    }

    if (profile.veModel) notes.push('Fee APR below is the LP share only; it excludes emissions.');

    return {
      fee,
      typeConfidence,
      lpShare: live && live.lpShare !== null ? live.lpShare
        : profile.lpShare === null || profile.lpShare === undefined ? 1.0 : profile.lpShare,
      confidence,
      profile,
      type,
      isVeModel: !!profile.veModel,
      notes
    };
  }

  // Exposed so the handbook can state the real number instead of a number someone typed.
  return { resolve, profileFor, feeFromName, V3_TIERS, profileCount: PROFILES.length };
})();
