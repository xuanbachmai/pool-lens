/*
 * The waterline is the picture the whole product is remembered by, so it is held to the numbers:
 * the shores it draws have to be the break-even points, and what it says about a pool has to be
 * what the analyser says about the same pool.
 */
import { suite, check, near, report, loadLP } from './harness.mjs';

const LP = loadLP(['util', 'parse', 'fees', 'backtest', 'swap', 'analyze', 'model', 'waterline']);
const W = LP.waterline;

suite('waterline: the shores are the break-even moves');
for (const fee of [0.001, 0.0329, 0.12, 0.5]) {
  const m = W.model({ fee });
  near(`fee ${fee}: exactly level with holding at the upper shore`, m.at(m.shores.up), 0, 1e-9);
  near(`fee ${fee}: and at the lower one`, m.at(m.shores.down), 0, 1e-9);
  check(`fee ${fee}: ahead between them, behind outside`,
    m.at(1) > 0 && m.at(m.shores.up * 1.05) < 0 && m.at(m.shores.down * 0.95) < 0);
  check(`fee ${fee}: both shores fit in the picture`, m.shores.up < m.span && m.shores.down > 1 / m.span);
}

suite('waterline: the edges of the range');
{
  const none = W.model({ fee: 0, ratio: 2 });
  near('with no fees a doubling is pure impermanent loss', none.net, -0.0571909584, 1e-8);
  check('fees over 100% leave no shore', W.model({ fee: 1.2 }).shores === null);
  check('a missing or negative fee is treated as none', W.model({ fee: -1 }).fee === 0 && W.model({ fee: undefined }).fee === 0);
  const far = W.model({ fee: 0.001, ratio: 2 });
  check('a marker far outside the shores still fits', far.span > 2);
}

suite('waterline: the drawing is always finite');
for (const [fee, ratio] of [[0, null], [0, 1], [0, 2], [0.0001, 1.001], [0.03, 2], [0.03, 0.2], [0.9, 40], [1.5, 0.01], [5, 1]]) {
  for (const width of [300, 1360]) {
    const svg = W.draw(W.model({ fee, ratio }), width, 260);
    check(`fee ${fee}, ratio ${ratio}, ${width}px has no broken coordinate`, !/NaN|Infinity|undefined/.test(svg),
      (svg.match(/.{30}(NaN|Infinity|undefined).{10}/) || [])[0]);
  }
}
{
  const under = W.draw(W.model({ fee: 0.03, ratio: 2 }), 900, 260);
  const over = W.draw(W.model({ fee: 0.09, ratio: 1.1 }), 900, 260);
  check('a loss is marked as under', /sea-mark under/.test(under) && /2\.72% under/.test(under));
  check('a gain is marked as over', /sea-mark over/.test(over) && / ahead</.test(over));
  check('the picture is described for a screen reader', /aria-label="Ahead of holding from/.test(under.replace(/\s+/g, ' ')));
}

suite('waterline: a pool\'s picture agrees with its analysis');
{
  const realised = { feePct: 3, ilPct: LP.analyze.ilV2(1.8) * 100, priceRatio: 1.8, windowDays: 30 };
  realised.netPct = realised.feePct + realised.ilPct;
  const r = { il: { realised, feeYieldOverHold: 0.2, holdDays: 30 } };
  const p = W.forPool(r);
  near('the marker sits at the net result Goal 3 reports', p.m.net * 100, realised.netPct, 1e-9);
  check('the caption calls a loss a loss', /class="down">[\s\S]*underwater/.test(W.renderPool(r)));
  const rate = W.forPool({ il: { realised: null, feeYieldOverHold: 0.02, holdDays: 45 } });
  check('without history it uses today\'s rate and claims no result', rate.m.net === null && rate.days === 45);
  check('and says so', /not enough price history/.test(W.renderPool({ il: { realised: null, feeYieldOverHold: 0.02, holdDays: 45 } })));
  check('with neither it draws nothing', W.renderPool({ il: { realised: null, feeYieldOverHold: null } }) === '');
}

suite('waterline: two charts on one page do not share a gradient');
{
  const id = () => W.draw(W.model({ fee: 0.05 }), 600, 260).match(/linearGradient class="sea-grad" id="(\w+)"[\s\S]*fill="url\(#(\w+)\)"/);
  const a = id(), b = id();
  check('each land refers to its own gradient', a && b && a[1] === a[2] && b[1] === b[2]);
  check('and the two differ', a && b && a[1] !== b[1]);
}

suite('waterline: small numbers are not rounded into a contradiction');
{
  const realised = { feePct: 0.004, ilPct: LP.analyze.ilV2(1.19) * 100, priceRatio: 1.19, windowDays: 30 };
  const html = W.renderPool({ il: { realised } });
  check('a sliver of fees is not printed as zero', /under 0\.01%/.test(html) && !/paid 0\.00%/.test(html));
}

report();
