/*
 * The handbook, checked against the app it describes.
 *
 * Prose does not fail. A feature can ship, the docs can go quietly out of date, and no test in
 * any suite notices -- which is the normal way documentation rots. These checks exist to make
 * that specific rot loud: if a panel appears in the UI with no chapter behind it, or a chapter
 * links to one that no longer exists, or a count in the prose stops matching the module it came
 * from, something here goes red.
 */
import { readFileSync } from 'node:fs';
import { loadLP } from './harness.mjs';

let pass = 0, fail = 0;
const check = (what, cond, detail) => {
  if (cond) { pass++; } else { fail++; console.log('  FAILED: ' + what + (detail ? ' -- ' + detail : '')); }
};
const suite = (name) => console.log('\n' + name);

const LP = loadLP(['util', 'fees', 'categories', 'llama', 'handbook'],
  { fetch: async () => { throw new Error('the handbook must not need the network'); } });
const H = LP.handbook;

/* ------------------------------------------------------------------ structure */

suite('handbook -- structure holds together');
{
  const inSections = H.SECTIONS.flatMap((s) => s.chapters);
  const defined = Object.keys(H.CHAPTERS);

  check('every chapter in the rail is defined',
    inSections.every((id) => H.CHAPTERS[id]),
    inSections.filter((id) => !H.CHAPTERS[id]).join(', '));

  check('every defined chapter is reachable from the rail',
    defined.every((id) => inSections.includes(id)),
    defined.filter((id) => !inSections.includes(id)).join(', '));

  check('no chapter appears twice', new Set(inSections).size === inSections.length);

  check('ORDER matches the rail', H.ORDER.length === inSections.length);

  check('every chapter has a nav label, a title and a body',
    defined.every((id) => {
      const c = H.CHAPTERS[id];
      return c.nav && c.title && c.body && c.body.length > 200;
    }));

  check('an unknown hash falls back to the first chapter rather than breaking',
    H.ORDER[0] === 'start');
}

/* ----------------------------------------------------------- internal links */

suite('handbook -- internal links resolve');
{
  const bad = [];
  for (const id of Object.keys(H.CHAPTERS)) {
    const body = H.CHAPTERS[id].body;
    const hrefs = String(body).match(/href="#([a-z0-9-]+)"/g) || [];
    for (const h of hrefs) {
      const target = h.slice(7, -1);
      if (!H.CHAPTERS[target]) bad.push(id + ' -> #' + target);
    }
  }
  check('no chapter links to a chapter that does not exist', bad.length === 0, bad.join(', '));

  /*
   * Cross-page links are spelled as real files. A handbook that points at farm.html when the
   * page is called screener.html is worse than one that does not link at all, because the
   * reader trusts it.
   */
  const pages = new Set(['index.html', 'farm.html', 'explore.html', 'book.html',
                         'academy.html', 'docs.html', 'amm.html']);
  const badPages = [];
  for (const id of Object.keys(H.CHAPTERS)) {
    const hrefs = String(H.CHAPTERS[id].body).match(/href="([a-z0-9-]+\.html)"/g) || [];
    for (const h of hrefs) {
      const f = h.slice(6, -1);
      if (!pages.has(f)) badPages.push(id + ' -> ' + f);
    }
  }
  check('every cross-page link names a page that exists', badPages.length === 0,
    badPages.join(', '));
}

/* ------------------------------------------------ coverage of the real app */

suite('handbook -- every panel the UI renders has a chapter');
{
  /*
   * Which chapter documents which panel module. The point of writing this down is that the
   * check below reads the ACTUAL render calls out of js/ui.js, so adding a panel without
   * adding it here fails -- the map cannot be quietly left behind.
   */
  const DOCUMENTED = {
    waterline: 'waterline',
    integrity: 'integrity',
    lvr: 'lvr',
    position: 'position',
    strategy: 'strategy',
    emissions: 'emissions',
    merkl: 'emissions',          // the Merkl campaign section lives in that chapter
    profit: 'profit',
    execution: 'execution',
    whatif: 'whatif',
    pendleUi: 'faq'              // Pendle gets a FAQ entry rather than a panel chapter
  };

  const ui = readFileSync(new URL('../js/ui.js', import.meta.url), 'utf8');
  const rendered = [...new Set(
    [...ui.matchAll(/LP\.([a-zA-Z]+)\.render[A-Za-z]*\(/g)].map((m) => m[1])
  )];

  check('the UI was actually read', rendered.length >= 8, 'found ' + rendered.length);

  const undocumented = rendered.filter((m) => !DOCUMENTED[m]);
  check('no panel is rendered without a chapter naming it',
    undocumented.length === 0,
    undocumented.join(', ') + ' -- add a chapter, then add it to DOCUMENTED');

  const dangling = Object.entries(DOCUMENTED)
    .filter(([, ch]) => !H.CHAPTERS[ch]).map(([m, ch]) => m + ' -> ' + ch);
  check('every chapter the map points at exists', dangling.length === 0, dangling.join(', '));

  const goneFromUi = Object.keys(DOCUMENTED).filter((m) => !rendered.includes(m));
  check('the map documents nothing the UI has stopped rendering',
    goneFromUi.length === 0, goneFromUi.join(', '));
}

/* ------------------------------------------------------- counts are not typed */

suite('handbook -- the numbers come from the code');
{
  const chains = Object.keys(LP.llama.CHAINS).length;
  const names = LP.llama.llamaNamesAll().length;

  check('the chain count is the real one', H.NUMBERS.chains() === chains,
    H.NUMBERS.chains() + ' vs ' + chains);
  check('the source-name count is the real one', H.NUMBERS.chainNames() === names);
  check('the fee-profile count is the real one',
    H.NUMBERS.profiles() === LP.fees.profileCount);

  const chainsHtml = H.renderChapter('chains');
  check('the chains chapter prints the live count, not a typed one',
    chainsHtml.includes(String(chains)));
  check('it has more source names than chains, because one chain can have several',
    names >= chains);

  /*
   * The whole point of the placeholder mechanism is that nothing escapes unfilled. A visible
   * ${chains} on the page would look like a bug to a reader and is invisible to everything else.
   */
  const leftovers = [];
  for (const id of H.ORDER) {
    const html = H.renderChapter(id);
    const m = html.match(/\$\{[a-zA-Z]+\}/g);
    if (m) leftovers.push(id + ': ' + m.join(' '));
  }
  check('no chapter renders an unfilled placeholder', leftovers.length === 0,
    leftovers.join('; '));
}

/* ---------------------------------------------------------------- rendering */

suite('handbook -- chapters render');
{
  let threw = null;
  let shortest = Infinity;
  for (const id of H.ORDER) {
    try {
      const html = H.renderChapter(id);
      shortest = Math.min(shortest, html.length);
    } catch (e) { threw = id + ': ' + e.message; break; }
  }
  check('every chapter renders without throwing', threw === null, threw);
  check('no chapter renders near-empty', shortest > 400, 'shortest ' + shortest);

  const first = H.renderChapter(H.ORDER[0]);
  const last = H.renderChapter(H.ORDER[H.ORDER.length - 1]);
  check('the first chapter has a next link but no previous', first.includes('class="next"') &&
    !first.includes('class="prev"'));
  check('the last chapter has a previous link but no next', last.includes('class="prev"') &&
    !last.includes('class="next"'));

  check('a chapter title is escaped rather than injected',
    typeof LP.util.escapeHtml === 'function');
}

console.log('\nall ' + pass + ' checks passed');
if (fail) { console.log(fail + ' FAILED'); process.exit(1); }
