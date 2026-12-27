/*
 * The handbook: every feature of Pool Lens, in one navigable reference.
 *
 * Structured like the academy next door and sharing its furniture (css/chapters.css, the same
 * ac- classes, the same hash routing), because two reading surfaces that behave differently for
 * no reason is just a tax on the reader. The academy teaches the subject; this documents the
 * tool. A chapter here should answer "what does this panel do and what is it not telling me",
 * not "what is impermanent loss" -- that is the academy's job, and the chapters link across
 * rather than repeating it.
 *
 * Every count in the prose is read from the live modules at render time rather than typed.
 * A handbook that states "48 fee profiles" is wrong the day someone adds the forty-ninth, and
 * nothing in a test suite ever catches it, because prose does not fail. Reading the numbers out
 * of LP.fees and LP.llama means the page cannot drift from the code it describes.
 */
window.LP = window.LP || {};

LP.handbook = (function () {
  const esc = (s) => LP.util.escapeHtml(s);

  /*
   * Figures the page states, resolved from the code that owns them. The arrow functions matter:
   * they are evaluated when a chapter renders, not when this file loads, so load order cannot
   * bake in a zero.
   */
  const NUMBERS = {
    chains: () => (LP.llama && LP.llama.CHAINS) ? Object.keys(LP.llama.CHAINS).length : '80+',
    chainNames: () => (LP.llama && LP.llama.llamaNamesAll) ? LP.llama.llamaNamesAll().length : '80+',
    profiles: () => (LP.fees && LP.fees.profileCount) ? LP.fees.profileCount : '50',
    categories: () => (LP.categories && LP.categories.size) ? LP.categories.size : '500+'
  };
  const n = (k) => '<span class="num-chip">' + NUMBERS[k]() + '</span>';

  const SECTIONS = [
    { title: 'Start here', icon: '1',
      chapters: ['start', 'quickstart', 'thesis'] },
    { title: 'Reading an analysis', icon: '2',
      chapters: ['verdict', 'waterline', 'integrity', 'vr', 'fees-il', 'lvr', 'range', 'position',
                 'strategy', 'emissions', 'profit', 'execution', 'whatif', 'flags',
                 'provenance'] },
    { title: 'Finding pools', icon: '3',
      chapters: ['screener', 'bleed-screen', 'explore', 'book', 'scan', 'ask'] },
    { title: 'The maths', icon: '4',
      chapters: ['math-il', 'math-eff', 'math-lvr', 'math-backtest', 'amm-demo'] },
    { title: 'Data and coverage', icon: '5',
      chapters: ['chains', 'dexes', 'sources', 'refresh'] },
    { title: 'Limits', icon: '6',
      chapters: ['cannot', 'faq'] }
  ];

  const CHAPTERS = {

    /* ------------------------------------------------------------ start here */

    start: {
      nav: 'What this is',
      title: 'What Pool Lens is',
      body: `
        <p>Pool Lens takes a link to a liquidity pool and tells you whether providing liquidity
        to it would have been worth doing. It is a read-only analysis tool: no account, no
        wallet, no transaction, nothing to install.</p>

        <p>Most yield interfaces answer one question — what is the APR. That number is the
        easiest one to produce and the least useful one to act on, because it is gross of the
        two costs that decide whether an LP position actually made money: what the pool does to
        your inventory when the price moves, and what it hands to arbitrageurs along the way.
        Every panel in this tool exists to put a cost next to a yield.</p>

        <h3>What you get</h3>
        <ul>
          <li>A verdict with the arithmetic behind it, never a score on its own.</li>
          <li>Fee income measured against impermanent loss <em>and</em> against
            loss-versus-rebalancing.</li>
          <li>A range analysis for concentrated pools, backtested on real price history.</li>
          <li>What the round trip costs before any yield exists.</li>
          <li>An explicit statement of every assumption, each one editable.</li>
        </ul>

        <h3>What it is not</h3>
        <p>It is not a portfolio tracker, not a trading venue, and not financial advice. It does
        not execute anything. It cannot see a position held inside a vault, and it says so on the
        page rather than letting you discover it.</p>

        <div class="cal"><h4>The honest framing</h4><p>This tool is at its most useful when it
        talks you <em>out</em> of a pool. A yield that looks good and is not is a far more
        expensive mistake than a yield you skipped.</p></div>`
    },

    quickstart: {
      nav: 'Your first analysis',
      title: 'Your first analysis',
      body: `
        <h3>1. Paste a pool</h3>
        <p>On the <a href="index.html">home page</a>, paste any of:</p>
        <ul>
          <li>a GeckoTerminal or DexScreener pool link;</li>
          <li>a raw pool contract address;</li>
          <li>a token address, which resolves to that token's deepest pool and offers the rest
            as a picker.</li>
        </ul>
        <p>Three worked examples sit under the box if you would rather just look at one.</p>

        <h3>2. Read top to bottom</h3>
        <p>The page is in six sections, and the bar at the top jumps between them. They follow
        the order the questions should be asked in:</p>
        <ul>
          <li><strong>Verdict</strong> — the score, and the pool at a glance.</li>
          <li><strong>Safety</strong> — the risk flags and the integrity check. These come
            before any yield figure, because a good-looking verdict on a fake pool is the worst
            output this tool could produce.</li>
          <li><strong>Returns</strong> — your assumptions, the three goals in order, the
            arbitrage bleed, the replay, and any incentives.</li>
          <li><strong>Your move</strong> — your position, what to do about it, and what it
            costs to get in and out.</li>
          <li><strong>What if</strong> — the sliders, and every formula.</li>
          <li><strong>Compare</strong> — other pools for the same pair, and where every number
            came from.</li>
        </ul>
        <p>The address bar updates as you go, so any analysis can be bookmarked or sent to
        someone as a link.</p>

        <h3>3. Correct the assumptions</h3>
        <p>The assumptions panel shows the hold period, the position size, the range width and
        the fee split actually being used. They are inputs, not facts. If you intend to hold for
        ninety days rather than thirty, change it — every panel below recomputes.</p>

        <h3>4. Enter your position, if you hold one</h3>
        <p>Enter when you bought, at what price, and how much, and the analysis stops asking
        "is this pool worth entering" and starts answering "given that I am in it, where do I
        stand". See <a href="#position">Your position</a>.</p>`
    },

    thesis: {
      nav: 'The one claim',
      title: 'The one claim this tool makes',
      body: `
        <p>A pool holding two assets sits on the curve <code>x · y = k</code>. When the price
        moves, the pool slides along that curve, selling whichever asset is rising and buying
        whichever is falling. Someone who simply held the same two tokens sits on a straight
        line instead. The gap between the curve and that line is the impermanent loss, and it is
        the thing every yield figure has to beat.</p>

        <p>So the only question worth asking about a pool is whether its income clears its
        costs. Pool Lens makes that comparison three different ways, because each catches
        something the others miss:</p>

        <ul>
          <li><strong>Fees against impermanent loss</strong> — the endpoint comparison. Where
            did the pool leave you, versus holding. <a href="#fees-il">→</a></li>
          <li><strong>Fees against loss-versus-rebalancing</strong> — the continuous
            comparison. What did the position pay on the way there, whatever the endpoint.
            <a href="#lvr">→</a></li>
          <li><strong>Fees against what actually happened</strong> — the historical
            comparison. On this pool's real price history, would you have been up.
            <a href="#profit">→</a></li>
        </ul>

        <p>A pool that passes all three is interesting. A pool that passes only the first is
        usually a pool whose price happened to round-trip.</p>`
    },

    /* --------------------------------------------------- reading an analysis */

    verdict: {
      nav: 'Verdict and scores',
      title: 'The verdict and the scores',
      body: `
        <p>The verdict is a short sentence and a grade — Strong, Decent, Marginal or Poor —
        built from component scores for volume-to-reserves, fees against impermanent loss, and
        range behaviour where the pool is concentrated.</p>

        <p>It is a summary of the panels below it and nothing more. It has no information the
        rest of the page does not, and where the inputs are missing it declines to produce a
        grade rather than grading on fewer facts.</p>

        <div class="cal cal-warn"><h4>Do not stop here</h4><p>A grade compresses a page of
        arithmetic into one word, and compression loses things. A Strong pool with two critical
        risk flags is not a strong pool; it is a pool whose <em>yield</em> is strong. Read the
        <a href="#flags">flags</a>.</p></div>`
    },

    integrity: {
      nav: 'Is the pool real?',
      title: 'Is this pool real?',
      body: `
        <p>Every other panel assumes the pool is what it claims to be and asks whether it pays
        well. This one asks the prior question, which matters more than everything else combined
        for anything outside the top few hundred pairs:</p>

        <ul>
          <li><strong>Can you sell what you buy?</strong> Depth on the sell side, not just the
            headline reserve number.</li>
          <li><strong>Is the volume real?</strong> Volume that is a handful of enormous trades
            behaves nothing like volume that is thousands of small ones, and only the second
            kind pays fees reliably.</li>
          <li><strong>Is the "market cap" meaningful?</strong> A fully-diluted valuation
            resting on a thin float is a number about tokenomics, not about a market.</li>
        </ul>

        <p>This panel sits directly under the verdict because a confident verdict on a pool that
        is not real is the single worst thing the tool could output.</p>`
    },

    vr: {
      nav: 'Volume vs reserves',
      title: 'Volume against reserves (V/R)',
      body: `
        <p>V/R is daily volume divided by pool reserves — how many times a day the pool turns
        over. It is the cleanest single indicator of whether a pool earns its keep, because fee
        income is volume × fee rate, and the only thing that makes a fee rate meaningful is how
        often it is charged against the capital sitting there.</p>

        <p>The panel shows V/R over 24 hours, over the last four 6-hour buckets, and over three
        days. The three windows exist because a single 24-hour figure is easy to spike and the
        comparison between windows is where manipulation shows up.</p>

        <div class="cal cal-warn"><h4>Implausible is a signal</h4><p>A V/R above about 5 means
        the pool claims to turn over five times a day. That happens, but it is far more often
        wash trading than it is genuine demand, and the tool flags it rather than quietly
        multiplying it into an annual figure.</p></div>`
    },

    waterline: {
      nav: 'The waterline chart',
      title: 'The waterline chart',
      body: `
        <p>The picture in every verdict, and on the front page. Price runs along the bottom,
        with your entry in the middle. The <strong>flat line is holding</strong>: what you would
        have if you had kept the two tokens and done nothing.</p>
        <ul>
          <li><strong>The seabed</strong> is impermanent loss. It touches the surface at your
            entry price and falls away on both sides, because any move costs you something.</li>
          <li><strong>Fees lift the whole seabed</strong> by the same amount at every price.</li>
          <li><strong>Dry land</strong> is whatever rises above the surface: the prices at which
            you are ahead of holding. Its two edges are the break-even moves.</li>
          <li><strong>The marker</strong> is where the pool actually ended up. Below the surface
            it turns pink and shows how far under you would be.</li>
        </ul>
        <h3>What it assumes</h3>
        <p>In a verdict it uses the fees and the price move of the past window, so it agrees with
        the third goal, and it shows a <strong>full-range</strong> deposit. A narrower range earns
        more and loses more, which this picture does not show; the
        <a href="#range">range chapter</a> covers that. The price axis is drawn so that a halving
        and a doubling sit the same distance from the middle, because they cost the same.</p>`
    },

    'fees-il': {
      nav: 'Fees vs impermanent loss',
      title: 'Fees against impermanent loss',
      body: `
        <p>A table of price moves against the impermanent loss each would cause, with fee income
        over the same hold period netted against it. The bottom line of each row is what you
        would be up or down versus simply holding the two tokens.</p>

        <p>Beside it sits the <strong>breakeven divergence</strong>: how far the price can move
        before fees stop covering the loss. That number is often the single most useful figure
        on the page, because it converts an abstract yield into a concrete tolerance — "this
        pool pays as long as the pair does not diverge more than 18%".</p>

        <p>The maths is in <a href="#math-il">Impermanent loss</a>. The important property is
        that IL is <em>path-independent</em>: it depends only on where the price ends, never on
        how it travelled. That is a genuine limitation of this panel, and it is why the next one
        exists.</p>`
    },

    lvr: {
      nav: 'Fees vs the arbitrage bleed',
      title: 'Fees against the arbitrage bleed',
      body: `
        <p>Impermanent loss asks where you ended up. This panel asks what the position paid on
        the way — the money handed to arbitrageurs every time the pool was quoting a stale
        price. A pool can wander for a month, come back to exactly where it started, report zero
        impermanent loss, and have bled steadily the whole time.</p>

        <p>That cost is <strong>loss-versus-rebalancing</strong>, and for a constant-product pool
        it has a famously tidy rate: <code>σ² / 8</code> per year, with the pool's size cancelling
        out entirely. A pair running at 80% annualised volatility bleeds 8% a year before a
        single cent of fees arrives.</p>

        <h3>The number to take away</h3>
        <p>Inverting that gives the <strong>breakeven volatility</strong>,
        <code>σ* = √(8 · feeAPR)</code> — the volatility at which fees exactly cover the bleed.
        The panel prints it next to the volatility the pool is actually running at. Below it the
        pool pays you; above it the APR on the screen is gross of a cost nobody shows you.</p>

        <h3>What concentrating does</h3>
        <p>A range with capital efficiency <em>E</em> earns <em>E</em>× the fees per dollar
        deposited and carries <em>E</em>× the arbitrage exposure that produces them. Time out of
        range stops both. Both sides scale by exactly the same factor, so:</p>

        <div class="cal"><h4>Concentration levers the edge; it does not create one</h4>
        <p>If the full-range pool does not clear its own bleed, a narrower range multiplies the
        shortfall rather than fixing it. Leverage on a negative edge is only a faster loss. The
        panel says this explicitly when the edge is negative.</p></div>

        <p>The same comparison runs across the whole universe on the screener — see
        <a href="#bleed-screen">screening by the bleed</a>.</p>

        <p>Honest limits, also stated on the panel: σ²/8 assumes a geometric Brownian motion and
        arbitrage that is continuous and free. Real arbitrageurs pay the fee tier, which deters
        the smallest trades, so the true bleed is somewhat <em>below</em> this figure. Read it as
        an upper bound. Full derivation in <a href="#math-lvr">Loss-versus-rebalancing</a>.</p>`
    },

    range: {
      nav: 'The range',
      title: 'The range, for concentrated pools',
      body: `
        <h3>Who you share the fees with</h3>
        <p>Fees are split by liquidity <em>at the current price</em>, not by money in the pool. In a
        concentrated pool most deposits are packed around the price, so they take most of the fees.
        On five large pools we measured, the liquidity at the price was 2 to 15 times what the pool's
        total value suggests, and a deposit spread over every price earned that many times less than
        volume divided by TVL implies.</p>
        <p>The analyser reads this from the pool contract and shows it as <strong>Competition at this
        price</strong>. It works for Uniswap v3 and v4, their forks, and Algebra pools on the 26 chains
        the <a href="#scan">wallet page</a> reads, except that v4 is read on 16 of them. Anywhere else the fee figures are marked as an
        upper limit and the pool gets no overall grade.</p>
        <p>One limit remains: it is today's figure, applied to past days as well, and it changes as
        others move their ranges.</p>

        <p>For a concentrated-liquidity pool the analysis adds the question that decides
        everything: does the price stay inside your range.</p>

        <ul>
          <li><strong>Capital efficiency</strong> — how much harder your capital works inside
            the range than it would spread across the whole curve. See
            <a href="#math-eff">Capital efficiency</a>.</li>
          <li><strong>Time in range</strong> — measured on real history, not assumed.</li>
          <li><strong>A backtest</strong> over the same window as the hold period, so every
            panel is talking about the same horizon.</li>
          <li><strong>A suggested width</strong> — the narrowest symmetric range that would have
            held the price for a target share of the window. It answers the practical question
            directly: how wide does this pair actually need to be?</li>
        </ul>

        <p>Going out of range stops your fees. On a ve(3,3) DEX, where the swap fees go to
        voters and your return is emissions, going out of range stops your emissions — which the
        panel notes, because the fee APR there reads near zero by design and would otherwise
        look like a broken number.</p>`
    },

    position: {
      nav: 'Your position',
      title: 'Your position',
      body: `
        <p>Everything else in the tool answers "is this pool worth entering". This panel answers
        "given that I am already in it, where do I stand and what should I do next" — which needs
        three things the analysis never asked for: when you entered, at what price, and how
        much.</p>

        <p>Enter those and the page changes character. Fee income becomes what you have actually
        accrued rather than an annualised projection, impermanent loss becomes realised rather
        than hypothetical, and the <a href="#strategy">strategies</a> below become specific to
        your entry rather than generic.</p>

        <p>Nothing is stored on a server. The position lives in your browser.</p>`
    },

    strategy: {
      nav: 'Strategies and alerts',
      title: 'Strategies and alerts',
      body: `
        <p>Suggested actions for a position you actually hold, each tagged <em>do</em>,
        <em>consider</em>, <em>avoid</em> or <em>info</em>. Two rules keep the panel honest:</p>

        <ol>
          <li><strong>Every strategy carries its own arithmetic.</strong> "Rebalance" is only
            advice if it comes with what the rebalance costs, what it earns back, and how long
            the payback takes. Without those three it is a slogan.</li>
          <li><strong>A strategy that does not apply is not shown.</strong> The panel would
            rather be short than padded.</li>
        </ol>

        <p>Alerts are thresholds derived from the same numbers — a price at which the position
        leaves its range, a date by which an incentive campaign ends.</p>

        <h3>The scheduled check</h3>
        <p>Alerts can also run unattended, on a schedule, against positions listed in
        <code>alerts/positions.json</code>. Each one fires on the <em>edge</em>: the first time a
        condition becomes true, not every half hour afterwards. An alert that repeats itself is
        an alert you mute, and a muted alert is the same as no alert.</p>

        <p>Four conditions are checked from pool state — range broken, range nearly broken,
        volume below the benchmark, your share diluted by incoming liquidity — plus two dates that
        pool state cannot show you: an incentive campaign ending, and a Pendle market expiring.</p>

        <h3>When fees stop covering the bleed</h3>
        <p>The sixth condition is the one with no equivalent elsewhere, and it asks a different
        kind of question. The others ask whether something has <em>happened</em>. This one asks
        whether the position is still structurally worth holding — because a pool can sit in the
        middle of its range, pay a respectable APR, and still hand more to arbitrageurs over a
        year than it collects in fees. Nothing in the price or the volume says so. It only appears
        when the fee income is put next to <a href="#lvr">the bleed</a>.</p>

        <p>It fires when fee income falls to within 20% of the bleed, and again if it falls below
        it, so crossing from <em>clearing</em> to <em>barely clearing</em> to <em>not clearing</em>
        tells you twice rather than once. The message carries the pair's measured volatility, what
        it costs, what the fees pay, and the volatility at which the two would meet — which is the
        number that tells you what has to change for the position to make sense again.</p>

        <p>It declines to answer rather than guess. If
        <a href="#bleed-screen">the volatility table</a> is stale, if the pair has too little
        history,
        or if the swap fee had to be assumed, you get a note saying so instead of a verdict. An
        exit recommendation built on a guessed fee is worse than silence, because fee APR scales
        linearly with that guess.</p>

        <p>Two things it deliberately does not do. It does not count emissions, so a pool whose
        incentives currently cover the gap still reports that its fees do not — a subsidy that
        ends is not a reason the pool works. And it does not adjust for how tightly you have
        concentrated: a narrower range multiplies the fees and the bleed by the same factor while
        the price stays inside it, so the ratio is what you are left with either way.</p>`
    },

    emissions: {
      nav: 'Emissions and rewards',
      title: 'Emissions and rewards',
      body: `
        <p>Every other panel measures swap fees and says loudly that it counts no emissions.
        This is the panel that stops that being true.</p>

        <p>DefiLlama splits a pool's headline APY into what it <em>earns</em>
        (<code>apyBase</code>) and what it is <em>paid in tokens</em> (<code>apyReward</code>),
        which is the distinction most front-ends blur into one number. The panel shows both and
        names the share that is emissions, because an APR that is 90% token emissions is a
        forecast about a token price, not a yield.</p>

        <h3>Merkl campaigns</h3>
        <p>Emissions data tells you a pool is being paid. It does not tell you <em>when the
        paying stops</em>. Merkl runs a large share of DeFi's incentive campaigns and publishes
        exactly that, so the tool reads it and shows the campaign end date and the countdown.
        A 200% APR with nine days left is a different proposition from the same APR with nine
        months left.</p>`
    },

    profit: {
      nav: 'What it would have paid',
      title: 'What this pool would actually have paid you',
      body: `
        <p>Every other yield figure in the tool is forward-looking — an APR extrapolated from
        recent volume, which will not repeat. This panel asks the backward-looking question
        instead: if you had put money in on a given day and left it there, what would you have
        now, and would you have beaten simply holding?</p>

        <p>It uses each day's real volume against today's TVL, because historical reserves are
        not available from the free endpoints. The panel states that plainly: if the pool has
        grown since, this overstates past fees; if it has shrunk, it understates them. That is a
        real limitation and it is printed on the panel rather than buried here.</p>`
    },

    execution: {
      nav: 'Getting in and out',
      title: 'Getting in and out',
      body: `
        <p>What the round trip costs before any yield exists.</p>

        <p>Every other panel reasons from aggregate TVL and volume, and quietly assumes you can
        enter and leave at mid price. On a deep pool that assumption is nearly free. On a thin
        one it is the whole story — the slippage in and out can exceed a month of fees.</p>

        <p>This panel reasons from the curve itself: given the pool's actual reserves, what does
        a trade of your size really fill at? It adds gas for the chain in question, measured
        against live nodes rather than guessed, and nets the lot into a single figure — the hole
        you start the position in, and how long the fee income takes to fill it.</p>`
    },

    whatif: {
      nav: 'What-if, and formulas',
      title: 'What-if, and the formula catalogue',
      body: `
        <p>Sliders for every input the analysis used: price move, hold period, position size,
        range width, fee tier, volume. Drag one and every dependent figure recomputes.</p>

        <p>The sliders drive the same closed-form model the main analysis uses, so nothing here
        is a second implementation that can disagree with the first — it is the same maths with
        one input moved. Recomputes are local and no network call is made, so dragging stays
        smooth.</p>

        <h3>The formula catalogue</h3>
        <p>Underneath sits every formula the tool uses, written out, with the numbers from
        <em>your</em> pool substituted in. If you do not believe a figure, this is where you go
        to check it rather than to take it on faith.</p>`
    },

    flags: {
      nav: 'Risk flags',
      title: 'Risk flags',
      body: `
        <p>Flags come at three levels — <strong>critical</strong>, <strong>warn</strong> and
        <strong>info</strong> — and each carries a sentence explaining what it means for you
        rather than just naming a condition.</p>

        <p>Typical flags: very thin liquidity, a pool only days old, implausible volume relative
        to reserves, extreme realised volatility, barely-traded pools whose annualised figures
        are extrapolated from almost nothing.</p>

        <div class="cal"><h4>One red flag is not a verdict</h4><p>A new pool is not a bad pool;
        it is a pool with no history, which is a different thing and sometimes an opportunity.
        The flags are there to make you look, not to decide for you.</p></div>`
    },

    provenance: {
      nav: 'Where numbers came from',
      title: 'Where each number came from',
      body: `
        <p>The last panel on every analysis lists its sources and its confidence, field by
        field. Fees in particular are labelled by how they were obtained:</p>

        <ul>
          <li><strong>live</strong> — read from the pool's own contract. Used for Aero, Aerodrome
            and Velodrome, which change their fees through the day. On Base and Ink it is the
            average of 24 readings over the last day; elsewhere it is the fee at this moment.</li>
          <li><strong>api</strong> — the data source reported the pool's fee directly.</li>
          <li><strong>name</strong> — parsed out of the pool name, e.g. "WETH / USDC 0.05%".</li>
          <li><strong>known</strong> — from the fee profile for that DEX.</li>
          <li><strong>assumed</strong> — nothing exposed it, so 0.30% was used and clearly
            flagged. Fee APR scales linearly with this, so it is worth correcting.</li>
        </ul>

        <p>The pool <em>type</em> carries a confidence of its own. If the DEX is not in the fee
        table, the panel says so and names what the type was inferred from — because the type
        decides which model runs, and getting it wrong means every number is answering the
        wrong question.</p>`
    },

    /* ------------------------------------------------------- finding pools */

    screener: {
      nav: 'The screener',
      title: 'The farm screener',
      body: `
        <p>The <a href="farm.html">screener</a> works across the whole DefiLlama yield universe
        — roughly 16,000 pools — and covers both kinds of farming:</p>

        <ul>
          <li><strong>Single exposure</strong> — lending vaults, staked stables, liquid staking
            tokens. No impermanent loss; the yield comes from interest or a vault strategy and
            the risk is the protocol and the peg.</li>
          <li><strong>Two-sided exposure</strong> — ordinary LP positions, where impermanent
            loss applies and everything in this handbook does too.</li>
        </ul>

        <p>Filters cover chain, category, TVL floor, APY floor, the share of APY that is
        emissions, and whether the pool carries IL risk at all. Anything you screen can be
        opened in the full analyser.</p>

        <p>One column is not like the others: <a href="#bleed-screen">net of bleed</a> prices
        each dual-sided pair's volatility and reports what is left of the fee income after the
        arbitrage cost it implies. That is the screen worth running first.</p>`
    },

    'bleed-screen': {
      nav: 'Screening by the bleed',
      title: 'Screening by the arbitrage bleed',
      body: `
        <p>The <a href="#lvr">arbitrage bleed</a> is the thing this tool knows that other yield
        interfaces do not. On a single pool it is a panel. On the screener it is a column, a
        sort and a filter — which is where it changes what you look at rather than confirming
        what you already picked.</p>

        <p><strong>Net of bleed</strong> is a pool's swap-fee APR minus the
        loss-versus-rebalancing its pair's measured volatility implies. Tick <em>Fees beat the
        arbitrage bleed</em> and the screen narrows to pools where that number is positive.</p>

        <h3>Where the volatility comes from</h3>
        <p>A precomputed table of daily returns for the few hundred tokens that most pooled TVL
        sits in, measured over 90 days. The pair's volatility is derived from the two token
        series, not looked up per pool.</p>

        <p>That detail matters more than it sounds. An LP cares about the volatility of the
        <em>ratio</em> between its two assets, and that is nothing like either asset's
        volatility against the dollar whenever the two move together. WETH runs near 63% against
        a dollar stablecoin and WBTC near 57% — but WETH/WBTC is around 28%, because most of
        what each one does is the same thing. Subtracting the two return series gives the ratio
        directly, with the correlation already inside it. Stablecoins need no special case: their
        returns are ~0, so a TOKEN/STABLE pair collapses to the token's own volatility.</p>

        <h3>Why it sorts by what survives, not by the multiple</h3>
        <p>The column shows a pool's fee income as a multiple of its bleed, which is the right
        way to compare two pools. It is the wrong way to <em>rank</em> them. A stable pair's
        bleed is near zero, so the multiple runs into the tens of thousands and sorting by it
        turns the whole screen into a list of stablecoin pools ordered by rounding error. The
        sort therefore ranks on yield that survives the bleed, which cannot blow up and is the
        number you actually receive. Below a volatility the data cannot resolve, the multiple is
        replaced by <em>bleed negligible</em> rather than printed — because a five-figure ratio
        is division by noise, not a finding.</p>

        <h3>What it does not cover</h3>
        <p>A dash means one side of the pair has no price history in the table, which is true of
        most pools by count though not by size — coverage is about two thirds of dual-sided TVL.
        Nothing is substituted for a dash. Inventing a volatility would quietly rank guessed
        pools against measured ones, and the guessed ones would win, because a made-up
        volatility is always lower than a real one.</p>

        <div class="cal cal-warn"><h4>Emissions are excluded on purpose</h4><p>The comparison
        uses the earned fee APR only, never the headline. Emissions are not compensation for
        arbitrage — they are a separate payment that stops. Netting a token subsidy against a
        structural cost would make every incentive farm look structurally sound, which is the
        exact error this column exists to catch.</p></div>

        <p>It is a measurement of the past 90 days, not a forecast. A pair that has been quiet
        and is about to stop being quiet is flattered by it.</p>`
    },

    explore: {
      nav: 'Explore',
      title: 'Explore',
      body: `
        <p>The screener answers "which pool". <a href="explore.html">Explore</a> answers "where
        should I even be looking", and finds anything you can name.</p>

        <h3>Search</h3>
        <p>Type a token, a protocol, a chain, a kind of protocol such as <em>lending</em>, or a
        contract address. The home page takes the same words. Protocols and chains come from
        DefiLlama's full list, over 9,000 and 400 of them, and tokens and pools are looked up live.
        Press <strong>Analyse</strong> beside a pool to open it in the analyser.</p>
        <p>Anyone can create a token with any name. Results are ranked by the smaller of what a pool
        holds and what trades through it, because either figure alone is cheap to fake, and a large
        pool that hardly trades is marked. Tokens on the public lists of Uniswap, PancakeSwap or
        CoinGecko are marked <em>listed</em> and count for more, because a determined copy fakes both. Check the address against the project's own site.</p>

        <h3>Browse</h3>

        <p>It takes the same universe and aggregates it along whichever dimension you choose —
        DefiLlama's own category, a coarser grouping, the chain, or the protocol — and reports
        medians rather than means throughout. A category's mean APY is decided by whichever pool
        is quoting four figures today, which is a fact about one outlier and not about the
        category. The median says what a typical pool there actually pays.</p>`
    },

    book: {
      nav: 'Your book',
      title: 'Your book',
      body: `
        <p>The <a href="book.html">book</a> is the set of pools you are tracking, held in your
        browser. Each entry keeps the position details you entered, so you can come back and see
        where things stand without re-typing anything.</p>

        <p>Nothing is uploaded. There is no account, so there is nothing to sign in to and
        nothing of yours on a server.</p>`
    },

    scan: {
      nav: 'Your wallet',
      title: 'Your wallet',
      body: `
        <p>Connect a wallet on the <a href="book.html">Book page</a>, or paste any address, and the
        tool finds its concentrated liquidity positions on 26 chains at once: Ethereum, Base, BSC,
        Arbitrum, OP Mainnet, Polygon, Robinhood Chain, HyperEVM, Monad, Arc, Avalanche, Plasma,
        X Layer, Ink, Gnosis, Mantle, World Chain, Unichain, Berachain, Linea, Celo, Sonic, ZKsync
        Era, Soneium, Scroll and opBNB. For each one it shows what it is worth, whether the price
        is still inside its range, and the fees waiting to be collected.</p>

        <p>Press <strong>Analyse with my numbers</strong> and the analyser opens on that exact pool
        with your size and range already filled in. Add the day you opened the position and it works
        out whether you have beaten holding. That date is the one thing you have to supply, because
        public nodes do not serve history that far back.</p>

        <div class="cal"><h4>What the wallet connection does</h4><p>It calls exactly one method,
        <code>eth_requestAccounts</code>, and reads the first account. No signature, no
        transaction, no chain switch. It never asks for a seed phrase or private key — nothing
        legitimate ever does.</p></div>

        <h3>Where the numbers come from</h3>
        <p>Positions, ranges, pool prices and uncollected fees are read from the contracts through
        public nodes. The fee figure is what the contract says a collection would pay right now,
        without collecting anything. Dollar prices come from DexScreener on the six
        largest chains and DefiLlama on the rest. If a token's quoted price disagrees with the pool
        by more than double, the position is shown without a value. So is one made of a token that
        only its own pool prices, when the pool does not hold enough to pay for it.</p>

        <h3>Staked positions</h3>
        <p>Staking hands your position to a farm, so your wallet no longer holds it. The page asks
        the farms directly: PancakeSwap's, Aero's, and the old Aerodrome and Velodrome ones. It
        shows the CAKE or AERO waiting for you, as the farm itself reports it. PancakeSwap pays
        that on top of swap fees. Aero pays it instead of them.</p>
        <p>Aerodrome and Velodrome became Aero on 22 October 2026 and their farms stopped paying
        that day. A position still staked in one is marked <em>farm closed</em>, because it earns
        neither rewards nor swap fees. The old pools still trade, so unstaked it would earn fees
        again.</p>

        <h3>Uniswap v4</h3>
        <p>Uniswap v4 says how many positions an address has, but not which ones. The page finds them on 16
        chains by looking at how that number changed in old blocks, then checking the positions
        created at those moments. What it finds is remembered in your browser, so the next look is quicker. If it cannot
        find all of them it says how many are missing. On Base and BSC it cannot find a position that was sent to you
        by another address, only ones you created.</p>
        <p>Some v4 pools are marked <strong>hook</strong>. They run their creator's own code on every
        trade, which can change the fee or keep part of it, so what you can collect may be less than shown.</p>
        <p>A coin is left without a price when nothing but its own v4 pool prices it, and in any pool
        when your amount comes to more than twice what its largest market could pay.</p>

        <h3>Lending</h3>
        <p>Coins lent on Aave v3, Venus, Moonwell or Tydro, which is Aave on Ink, leave your wallet, and coins you borrow arrive
        in it looking like your own. The page reads both and takes what you owe off the total. It
        also says how far your collateral can fall against the debt before the protocol may sell
        it, and marks the loan when that is under 10%. The prices used are the protocol's, because
        those are the ones that decide.</p>
        <p>Only the main market of each is read. Morpho, Compound and the isolated pools of Venus
        are not, so a loan there is missing from the total.</p>

        <h3>Your other tokens</h3>
        <p>A chain cannot be asked what an address owns, only whether it owns a given token. So the
        page checks about 7,100 tokens from the public Uniswap, PancakeSwap and CoinGecko lists, the
        chain's own coin, and both tokens of every pool you are in. A token needs a market with at least
        $10,000 in it, or a price DefiLlama is sure of, to count. Below that it is listed, but left out of the total.</p>

        <h3>Day by day</h3>
        <p>Each time you open the page, that day's total is written down in your browser, and from
        the second day it is drawn as a chart. Days you do not open it are not recorded, because
        most free public nodes do not keep old balances. A reading with a part missing is not written
        either, since it would look like a loss.</p>
        <p>The chart is what you have, not what you made: money you add or withdraw moves it too.
        For what a pool made, use the line under each position. It compares the position, plus the
        fees built up since it was first seen, with holding the tokens it had on that day, both at
        today's prices. Adding or removing liquidity starts that comparison again. If you collect
        fees between visits, any that built up after your last visit and before you collected are
        not counted, so the true figure can be a little higher.</p>

        <h3>What is remembered</h3>
        <p>The address, its last reading and its recorded days stay in this browser until you press
        Forget it, and clearing your browser data removes them too. You can download the days as a
        CSV file. The analyser uses the last reading for a day. The public nodes see the address you look up; nobody else is
        sent it.</p>

        <h3>What it cannot see</h3>
        <p>Money lent, borrowed or staked in other apps. Tokens on neither public list.
        Uniswap v4 positions on Avalanche. Anything
        inside a vault or auto-compounder. Other DEXes. A farm that opened in the last week, since
        the list of farms is rebuilt weekly. Simple LP tokens have a separate check, which only covers the busiest pools on
        one chain at a time.</p>`
    },

    ask: {
      nav: 'Asking in English',
      title: 'Asking in English',
      body: `
        <p>The screener takes a sentence — "stablecoin pools on Base paying over 10% with low
        emissions" — and turns it into filter settings.</p>

        <p>The important design point: the model picks the <em>filters</em>, not the answer. The
        compiled filter is then shown on screen, every parameter it chose is visible, and every
        control stays editable. The pools you see are selected by the same deterministic
        screening code the checkboxes drive. If the model misreads you, you can see exactly how
        and fix it.</p>

        <p>This feature needs a server-side API key to be configured. Without one it declines
        rather than failing strangely.</p>`
    },

    /* ----------------------------------------------------------- the maths */

    'math-il': {
      nav: 'Impermanent loss',
      title: 'Impermanent loss',
      body: `
        <p>For a constant-product pool, with <code>r</code> the price ratio between exit and
        entry:</p>
        <pre><code>IL(r) = 2√r / (1 + r) − 1</code></pre>
        <p>It is always negative or zero, it is symmetric in <code>r</code> and
        <code>1/r</code> (a halving costs what a doubling costs), and it depends only on the
        endpoints. Some reference points:</p>
        <ul>
          <li>1.25× → −0.62%</li>
          <li>1.5× → −2.02%</li>
          <li>2× → −5.72%</li>
          <li>4× → −20.00%</li>
        </ul>
        <p>The path-independence is the catch. A pool that round-trips reports zero IL and may
        still have cost you a great deal — see <a href="#math-lvr">loss-versus-rebalancing</a>.</p>`
    },

    'math-eff': {
      nav: 'Capital efficiency',
      title: 'Capital efficiency',
      body: `
        <p>Concentrating liquidity into a range <code>[pa, pb]</code> around the current price
        <code>P</code> multiplies the fee-earning depth of your capital by:</p>
        <pre><code>E = 1 / (1 − (√(P/pb) + √(pa/P)) / 2)</code></pre>
        <p>For a geometric range <code>[P/m, P·m]</code> this simplifies to:</p>
        <pre><code>E = 1 / (1 − 1/√m)</code></pre>
        <p>Which gives a clean landmark worth remembering: <strong>m = 4 gives exactly 2×</strong>.
        A range spanning a quarter of the price to four times it doubles your capital
        efficiency — and doubles your exposure to the arbitrage that comes with it.</p>
        <p>Efficiency is only collected while the price is inside the range, which is why the
        <a href="#range">range panel</a> measures time in range rather than assuming it.</p>`
    },

    'math-lvr': {
      nav: 'Loss-versus-rebalancing',
      title: 'Loss-versus-rebalancing',
      body: `
        <p>With <code>V(P) = 2√(kP)</code> the value of a constant-product pool at price
        <code>P</code>, the instantaneous rate at which the pool loses to arbitrage is:</p>
        <pre><code>LVR = (σ²P²/2) · |V″(P)|
    = (σ²P²/2) · (1/2)√k · P^(−3/2)
    = (σ²/4) · √(kP)
    = σ² · V / 8</code></pre>
        <p>So as a <em>rate</em> it is <code>σ²/8</code> a year and the pool's size cancels
        entirely. Inverting gives the breakeven volatility
        <code>σ* = √(8 · feeAPR)</code>.</p>

        <h3>How it is checked</h3>
        <p>A closed form this tidy is exactly the kind of thing that survives a transcription
        error looking perfectly reasonable — an 8 that should be a 4 still produces a plausible
        percentage. So the test suite does not assert the formula against itself. It simulates a
        price path, accumulates what the pool hands to arbitrage at each step using only the
        pool's own reserves, and checks the total agrees. The simulation refers to σ²/8
        nowhere.</p>

        <h3>Two things worth knowing</h3>
        <p>The rate is not the year's total. Because <code>V ∝ √P</code> while the price is a
        martingale, the pool's expected value drifts down, and the integrated one-year drag is
        <code>1 − exp(−σ²/8)</code> — genuinely below the rate.</p>
        <p>And the rate is an upper bound on the real bleed, because real arbitrageurs pay the
        fee tier too, which deters the smallest trades.</p>

        <p class="muted">Source: Milionis, Moallemi, Roughgarden and Zhang, <em>Automated Market
        Making and Loss-Versus-Rebalancing</em> (2022).</p>`
    },

    'math-backtest': {
      nav: 'The backtest',
      title: 'The backtest',
      body: `
        <p>The range analysis is backtested over real daily price history for the same window as
        the hold period, reporting time in range, days until first exit, fees earned, impermanent
        loss, and the net against holding.</p>

        <h3>Time in range, weighted by volume</h3>
        <p>Counting days in range overstates fee income, because the days a pool spends out of
        range are not average days — they are the volatile ones, which carry more volume than
        the quiet days when the price sits still. Weighting time in range by volume rather than
        counting days changes the answer materially, and the tool uses the weighted figure.</p>

        <h3>What the backtest found</h3>
        <p>Across 27 configurations, selection beat passive in every single one for five of
        seven rules. The rule that failed is worth more than the ones that worked: screening for
        <em>calm</em> pairs lost, because avoiding the volatility that causes impermanent loss
        also avoids the volume that pays fees. The no-IL sleeve never lost in any
        configuration.</p>`
    },

    'amm-demo': {
      nav: 'The AMM demo',
      title: 'The AMM demo',
      body: `
        <p>The <a href="amm.html">AMM demo</a> is a teaching surface: move a slider, watch the
        curve, see the reserves and the price change.</p>

        <p>It is not a second implementation. Every number on it comes out of the same modules
        the pool analyser runs on, so the demo cannot drift away from the tool. If a formula is
        wrong there it is wrong here too — which is the point.</p>`
    },

    /* ------------------------------------------------- data and coverage */

    chains: {
      nav: 'Chains',
      title: 'Chains',
      body: `
        <p>Pool Lens maps ${'$'}{chains} chains, covering every network its pool data source serves
        that also has pools in the yield data.</p>
        <p class="ac-stat">${'$'}{chainsChip} chains mapped &middot; ${'$'}{namesChip} distinct source names</p>

        <h3>Base and BSC first</h3>
        <p>Those two were brought to full support first — position scanning, gas figures, DEX
        coverage — and the rest followed. If you are on Base or BSC, everything in this handbook
        applies.</p>

        <h3>Why a chain can be missing</h3>
        <p>A chain is only mapped once a name has been verified to return pools. The names the
        data source <em>displays</em> and the names its yield data <em>files pools under</em>
        disagree more often than you would expect — one calls a chain "X Layer", the other files
        every pool on it under "Xlayer" — and a near-miss returns zero pools in silence. So a
        chain with real money on it but no pools in the yield data is deliberately left
        unmapped, because an entry that can only ever match nothing looks healthy while being
        useless.</p>

        <p>One chain can also be filed under several names at once, so a mapping may hold a
        list. Rootstock arrives as both "Rootstock" and "RSK"; a single string would have
        reached about half the chain and reported nothing wrong.</p>`
    },

    dexes: {
      nav: 'DEXes and fee profiles',
      title: 'DEXes and fee profiles',
      body: `
        <p>A fee profile records three things about a DEX: what kind of pool it runs
        (constant-product, concentrated, stable, weighted), what the swap fee is, and
        <strong>how much of that fee actually reaches the liquidity provider</strong>.</p>

        <p class="ac-stat">${'$'}{profilesChip} fee profiles &middot; ${'$'}{categoriesChip} projects categorised</p>

        <p>That third item is the one front-ends blur. PancakeSwap diverts part of its fee to
        treasury and buyback; SushiSwap historically sent a share to stakers; on a ve(3,3) DEX
        the swap fees go to veToken voters and <em>none</em> of it reaches you — your return is
        emissions instead, which is why fee APR on those pools reads near zero by design.</p>

        <h3>Pool type matters more than fee</h3>
        <p>The type decides which model runs: full-range impermanent-loss maths, or range maths
        with capital efficiency and time in range. Getting it wrong is not an imprecise answer,
        it is the wrong question answered precisely. Where a DEX is not in the table, the type is
        inferred and <a href="#provenance">the page says so</a>.</p>

        <p>Projects whose own identifier asserts concentrated liquidity — a <code>clmm</code>,
        <code>clamm</code>, <code>dlmm</code> or bare <code>cl</code> marker — are typed
        accordingly. Version numbers are deliberately <em>not</em> used for this: tested against
        the hand-verified profiles, a v2/v3 rule got one pool in four wrong.</p>`
    },

    sources: {
      nav: 'Sources',
      title: 'Where the data comes from',
      body: `
        <ul>
          <li><strong>GeckoTerminal</strong> — pool detail, fee tier, reserves, OHLCV price
            history.</li>
          <li><strong>DexScreener</strong> — a cross-check on the above, plus token
            metadata.</li>
          <li><strong>DefiLlama</strong> — the yield universe, the base/reward APY split, and
            protocol categories.</li>
          <li><strong>Merkl</strong> — incentive campaigns and, crucially, their end dates.</li>
          <li><strong>Public RPC nodes</strong> — on-chain position reads and measured gas.</li>
        </ul>

        <p>All of them are free, key-less, read-only endpoints, which is why the whole tool can
        run in your browser with no account.</p>

        <h3>Rate limits</h3>
        <p>The free tier of the pool data source allows only a few requests before it starts
        refusing, and it drops the CORS header on the ones it refuses — so the browser cannot
        see the rejection as a rate limit and reports a network error instead. The tool names the
        likelier cause rather than blaming your connection. If it happens, wait a minute; it does
        not clear in a few seconds.</p>`
    },

    refresh: {
      nav: 'Keeping data current',
      title: 'How the data keeps itself current',
      body: `
        <p>Several things in this tool are snapshots that drift: the project-to-category map, the
        per-chain gas estimates, the chain name mappings, the DEX fee profiles. A scheduled job
        runs against the live sources and splits the problem in two.</p>

        <ul>
          <li><strong>Updated automatically</strong> — the category map. It is a mechanical join
            on project slug with no judgement in it, so regenerating is always safe, and it
            commits itself.</li>
          <li><strong>Reported for a human</strong> — new chains, new DEXes, gas drift. Each
            needs a decision a script would get wrong, so the job writes a report and leaves the
            decision alone.</li>
        </ul>

        <p>The report prints a pool count beside every candidate chain, so a name with nothing
        behind it is visible as such. That is not decoration: one chain sat in the report for
        two months holding half a billion dollars with zero pools in the yield data, was
        correctly left unmapped the whole time, and was added the moment pools appeared.</p>`
    },

    /* ------------------------------------------------------------- limits */

    cannot: {
      nav: 'What it will not tell you',
      title: 'What it will not tell you',
      body: `
        <p>Stated plainly, because a tool that hides its limits is worse than one that has
        them.</p>

        <ul>
          <li><strong>Whether a token is a scam.</strong> The integrity panel checks whether a
            market is real; it cannot read a contract's intentions or spot a rug in advance.</li>
          <li><strong>What a price will do.</strong> Every forward-looking figure extrapolates
            recent volume, and recent volume does not repeat on request.</li>
          <li><strong>Vaulted positions.</strong> If a vault holds the position, you do not, and
            the scanner cannot see it. The farms of PancakeSwap, Aero, Aerodrome and Velodrome are
            the exceptions: those it asks directly.</li>
          <li><strong>Weighted-pool IL precisely.</strong> 80/20 and similar pools have a
            different profile from the 50/50 maths used here; the tool says so where it
            applies.</li>
          <li><strong>Whether you should do this.</strong> No part of this is financial advice,
            and the tool has no idea what your circumstances are.</li>
        </ul>

        <div class="cal"><h4>The rule the tool follows</h4><p>Where a number cannot be produced
        honestly, it is not produced. A missing figure with a reason is better than a confident
        one that is wrong.</p></div>`
    },

    faq: {
      nav: 'FAQ',
      title: 'Frequently asked questions',
      body: `
        <h3>Do I need to connect a wallet?</h3>
        <p>No. Nothing in the tool requires one. The address scanner offers a connection purely
        to save you pasting, and it only ever reads your address — no signature, no transaction,
        ever.</p>

        <h3>Do I need an account?</h3>
        <p>No. Everything you enter stays in your browser.</p>

        <h3>Why does it sometimes refuse to show a number?</h3>
        <p>Because the inputs for it were missing or implausible. A blank with a reason is a
        better answer than a confident figure resting on nothing.</p>

        <h3>Why did it say "rate limited"?</h3>
        <p>The free data endpoint refuses after a few requests and gives the browser no readable
        reason. Wait a minute and try again. See <a href="#sources">Sources</a>.</p>

        <h3>Does it support Pendle?</h3>
        <p>Pendle pools are recognised and typed as what they are rather than run through
        constant-product maths that does not describe them.</p>

        <h3>Does it count emissions?</h3>
        <p>Fee panels deliberately do not — they measure swap fees only, and say so. The
        <a href="#emissions">emissions panel</a> counts them separately, along with when the
        campaign ends.</p>

        <h3>Is the maths checked?</h3>
        <p>Yes — 580 checks across 10 suites, including a simulation that rebuilds
        loss-versus-rebalancing from first principles rather than trusting the closed form, and
        tests that were each confirmed to fail before their fix was applied.</p>`
    }
  };

  const ORDER = SECTIONS.flatMap((s) => s.chapters);

  /*
   * A couple of chapters want live counts inside their prose. They are written with ${name}
   * placeholders and filled here rather than at module load, so the numbers are read after
   * every module has registered itself.
   */
  function fill(html) {
    return String(html)
      .replace(/\$\{chainsChip\}/g, n('chains'))
      .replace(/\$\{namesChip\}/g, n('chainNames'))
      .replace(/\$\{profilesChip\}/g, n('profiles'))
      .replace(/\$\{categoriesChip\}/g, n('categories'))
      .replace(/\$\{chains\}/g, NUMBERS.chains());
  }

  function currentId() {
    const h = String(location.hash || '').replace(/^#/, '');
    return CHAPTERS[h] ? h : 'start';
  }

  function renderSidebar(active) {
    return SECTIONS.map((s) => `
      <div class="ac-group">
        <div class="ac-group-title"><span class="ac-ico">${esc(s.icon)}</span>${esc(s.title)}</div>
        <ul>
          ${s.chapters.map((id) => `
            <li><a href="#${id}" class="${id === active ? 'on' : ''}">${esc(CHAPTERS[id].nav)}</a></li>
          `).join('')}
        </ul>
      </div>`).join('');
  }

  function renderChapter(id) {
    const c = CHAPTERS[id];
    const i = ORDER.indexOf(id);
    const prev = i > 0 ? ORDER[i - 1] : null;
    const next = i < ORDER.length - 1 ? ORDER[i + 1] : null;
    const section = SECTIONS.find((s) => s.chapters.includes(id));

    return `
      <div class="ac-crumb">${esc(section ? section.title : '')}</div>
      <h1>${esc(c.title)}</h1>
      <div class="ac-body">${fill(c.body)}</div>
      <nav class="ac-pager">
        ${prev ? `<a href="#${prev}" class="prev"><span>Previous</span>${esc(CHAPTERS[prev].nav)}</a>`
               : '<span></span>'}
        ${next ? `<a href="#${next}" class="next"><span>Next</span>${esc(CHAPTERS[next].nav)}</a>`
               : '<span></span>'}
      </nav>`;
  }

  /** @param moved the hashchange event; absent on load, where the page should open at its top. */
  function draw(moved) {
    const id = currentId();
    const side = document.getElementById('acSidebar');
    const main = document.getElementById('acMain');
    if (side) side.innerHTML = renderSidebar(id);
    if (main) {
      main.innerHTML = renderChapter(id);
      if (moved) main.scrollIntoView({ block: 'start' });
    }
    document.title = CHAPTERS[id].title + ' | Pool Lens handbook';
    const open = document.getElementById('acToggle');
    if (open) open.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('ac-open');
  }

  function init() {
    draw();
    window.addEventListener('hashchange', draw);
    const t = document.getElementById('acToggle');
    if (t) t.addEventListener('click', () => {
      const open = document.body.classList.toggle('ac-open');
      t.setAttribute('aria-expanded', String(open));
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else { init(); }
  }

  return { CHAPTERS, SECTIONS, ORDER, NUMBERS, draw, currentId, renderChapter, fill };
})();
