/*
 * Build data/token-vol.json: daily log returns for the tokens that matter, so the screener can
 * work out what any pair's volatility actually is.
 *
 * Why returns and not a volatility number per token.
 *
 * An LP position cares about the volatility of the RATIO between its two assets, not about
 * either asset's volatility against the dollar. Those are very different quantities whenever
 * the two move together: WETH runs at about 64% against USDC and WBTC at about 57%, but
 * WETH/WBTC is near 29%, because most of each one's movement is the same movement. Combining
 * two scalar volatilities needs a correlation, and shipping a 400x400 correlation matrix is
 * absurd when the returns themselves are smaller than it.
 *
 * Returns make it fall out for free. log(A/B) differenced is logret(A) - logret(B), so the
 * ratio's return series is a subtraction, and its standard deviation is the pair volatility
 * with the correlation already in it. Stablecoins need no special case either: their returns
 * are ~0, so a TOKEN/STABLE pair reduces to the token's own volatility on its own.
 *
 * Values are stored as integers in units of 1e-4 (a basis point) because four significant
 * figures on a daily return is already more than the estimate deserves, and it roughly halves
 * the file.
 */
import { writeFileSync } from 'node:fs';

const DAYS = 90;
const TOKENS = 400;
/*
 * The endpoint caps a request at 500 data points TOTAL -- coins x span, not coins. It says so
 * in the 400 body, which is the only reason this was not a long afternoon: asking for 40 coins
 * at 90 days is 3600 points and fails outright rather than truncating. 5 x 90 = 450 fits.
 */
const BATCH = Math.floor(500 / (DAYS + 1));
const SCALE = 10000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = (chain) => String(chain).toLowerCase().replace(/\s+/g, '-');
const keyOf = (chain, addr) => slug(chain) + ':' + String(addr).toLowerCase();

/* A key the coins endpoint can actually parse. A chain with a space in its display name, or a
 * non-EVM "address" that is really a symbol, produces a 400 for the WHOLE batch -- which is how
 * the first attempt at this lost 25 good tokens to one bad one. */
const usable = (k) => /^[a-z0-9-]+:(0x[0-9a-f]{40}|[a-z0-9._-]{2,64})$/.test(k);

console.log('Reading the yield universe...');
const pools = (await (await fetch('https://yields.llama.fi/pools')).json()).data;
const two = pools.filter((p) => p.ilRisk === 'yes'
  && Array.isArray(p.underlyingTokens) && p.underlyingTokens.length === 2);

const tvlBy = new Map();
for (const p of two) {
  for (const t of p.underlyingTokens) {
    const k = keyOf(p.chain, t);
    if (!usable(k)) continue;
    tvlBy.set(k, (tvlBy.get(k) || 0) + (p.tvlUsd || 0));
  }
}
const ranked = [...tvlBy.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOKENS).map((x) => x[0]);
console.log('  ' + two.length + ' two-token pools, ' + tvlBy.size +
            ' usable tokens, taking the top ' + ranked.length + ' by pooled TVL');

const start = Math.floor(Date.now() / 1000) - DAYS * 86400;
const out = {};
let failures = 0;

for (let i = 0; i < ranked.length; i += BATCH) {
  const chunk = ranked.slice(i, i + BATCH);
  const url = 'https://coins.llama.fi/chart/' + chunk.join(',') +
              '?start=' + start + '&span=' + DAYS + '&period=1d';
  let coins = {};
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url);
      if (r.ok) { coins = (await r.json()).coins || {}; break; }
      /* A 400 is our mistake and will notchange by repeating it; a 429 or a 5xx might. */
      if (r.status === 400) {
        failures++; console.log('  batch ' + (i / BATCH + 1) + ': HTTP 400 ' +
          (await r.text()).slice(0, 120)); break;
      }
      if (attempt === 2) { failures++; console.log('  batch ' + (i / BATCH + 1) + ': HTTP ' + r.status); }
      else await sleep(1500 * (attempt + 1));
    } catch (e) {
      if (attempt === 2) { failures++; console.log('  batch ' + (i / BATCH + 1) + ': ' + e.message); }
      else await sleep(1500 * (attempt + 1));
    }
  }

  for (const [k, c] of Object.entries(coins)) {
    const pts = (c.prices || []).filter((x) => x.price > 0);
    if (pts.length < 30) continue;             // too little history to say anything about sigma
    const r = [];
    for (let j = 1; j < pts.length; j++) {
      r.push(Math.round(Math.log(pts[j].price / pts[j - 1].price) * SCALE));
    }
    /*
     * e is the last observation, as a whole day. Two series are only comparable end-to-end if
     * they actually end together: every token here was asked for with the same start and span,
     * so a SHORTER array means the token is younger, not that its feed went stale -- and
     * aligning from the end stays correct. A feed that quietly stopped updating would break
     * that assumption silently, and this is what lets the reader refuse the pair instead.
     */
    out[k.toLowerCase()] = { s: c.symbol || '?', e: Math.round(pts[pts.length - 1].timestamp / 86400), r };
  }
  process.stdout.write('  ' + Object.keys(out).length + ' tokens\r');
  await sleep(250);
}
console.log('\n  got history for ' + Object.keys(out).length + ' of ' + ranked.length +
            (failures ? ' (' + failures + ' batches failed)' : ''));

/* How many pools can now be priced? This is the number worth reporting, because token count is
 * not the point -- a token only helps if the OTHER side of its pair is covered too. */
let covered = 0, coveredTvl = 0, totalTvl = 0;
for (const p of two) {
  totalTvl += p.tvlUsd || 0;
  if (p.underlyingTokens.every((t) => out[keyOf(p.chain, t)])) {
    covered++; coveredTvl += p.tvlUsd || 0;
  }
}

const doc = {
  asOf: new Date().toISOString().slice(0, 10),
  days: DAYS,
  scale: SCALE,
  note: 'Daily log returns x' + SCALE + '. Pair volatility is the standard deviation of the ' +
        'difference between two tokens\' series, annualised by sqrt(365).',
  coverage: { pools: covered, ofPools: two.length,
              tvlPct: +(100 * coveredTvl / totalTvl).toFixed(1) },
  tokens: out
};
writeFileSync('data/token-vol.json', JSON.stringify(doc));
console.log('  covers ' + covered + ' / ' + two.length + ' two-token pools (' +
            doc.coverage.tvlPct + '% of their TVL)');
console.log('  wrote data/token-vol.json');
