/*
 * Tests for the design tokens.
 *
 * These exist because the stylesheet drifted twice, the same way both times: a component gets
 * written in a hurry with a measured-by-eye padding and radius, nobody notices because it looks
 * fine on its own, and six months later there are eleven radii and five control paddings and no
 * two rows of controls on the site line up. A comment saying "use the tokens" does not stop
 * that. A failing test does.
 *
 * The rule enforced here is narrow on purpose: a literal is only a bug where a token exists for
 * the job. Font sizes, radii and weights have scales, so a literal is always wrong. Paddings,
 * gaps and margins have a grid that is guidance rather than law -- a 3px nudge inside a pill is
 * a legitimate optical correction -- so those are not policed.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { suite, check, report } from './harness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const cssFiles = readdirSync(join(ROOT, 'css')).filter((f) => f.endsWith('.css'));
const htmlFiles = readdirSync(ROOT).filter((f) => f.endsWith('.html'));

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

/** Strip comments, so a literal quoted in prose is not read as a declaration. */
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Only the <style> blocks of a page; the body is markup, not CSS. */
function styleBlocks(html) {
  return [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
}

/** Every stylesheet, plus every page's inline styles, as { name, css }. */
function allStyles() {
  const out = cssFiles.map((f) => ({ name: `css/${f}`, css: stripComments(read(`css/${f}`)) }));
  for (const f of htmlFiles) {
    const css = stripComments(styleBlocks(read(f)));
    if (css.trim()) out.push({ name: `${f} <style>`, css });
  }
  return out;
}

const styles = allStyles();

/* ------------------------------------------------------- the tokens exist */

suite('design — the scales are defined');
{
  const app = read('css/app.css');
  const declared = (name) => new RegExp(`^\\s*--${name}:`, 'm').test(app);

  check('there is a type scale', ['t-2xs', 't-xs', 't-sm', 't-md', 't-lg',
    't-xl', 't-2xl', 't-3xl', 't-4xl', 't-5xl', 't-6xl'].every(declared));
  check('there is a radius scale',
    ['r-xs', 'r-sm', 'r-md', 'r-lg', 'r-xl', 'r-pill'].every(declared));
  check('there is a weight scale',
    ['w-body', 'w-medium', 'w-semi', 'w-bold'].every(declared));
  check('there is a spacing grid',
    ['s-1', 's-2', 's-3', 's-4', 's-5', 's-6', 's-7', 's-8'].every(declared));
  check('there are elevation steps',
    ['elev-1', 'elev-2', 'elev-3', 'edge'].every(declared));
  check('there is a focus ring and an easing curve', ['ring', 'ease'].every(declared));

  // The spacing grid is only a grid if its steps are multiples of four.
  const spacing = [...app.matchAll(/^\s*--s-\d: (\d+)px;/gm)].map((m) => Number(m[1]));
  check('every spacing step is on the 4px grid',
    spacing.length === 8 && spacing.every((n) => n % 4 === 0),
    `got ${spacing.join(', ')}`);
  check('the spacing steps ascend',
    spacing.every((n, i) => i === 0 || n > spacing[i - 1]));

  // The floor only holds if there is no step below it to reach for: a 13px step existed for
  // exactly one pass, and a quarter of the screener drifted back onto it. Reinstating --t-3xs
  // fails here, which is the point.
  const sizes = [...app.matchAll(/^\s*--t-[0-9a-z]+:\s*(\d+)px;/gm)].map((m) => Number(m[1]));
  check('no step on the type scale is below 14px',
    sizes.length === 11 && Math.min(...sizes) === 14,
    `got ${sizes.join(', ')}`);
}

/* ------------------------------------------------- nothing bypasses them */

suite('design — no component bypasses a scale');
{
  // A literal font-size. The one exception is a relative em, which scales with its context
  // rather than opting out of the scale.
  const sizeOffenders = [];
  for (const { name, css } of styles) {
    for (const m of css.matchAll(/font-size:\s*([0-9.]+(?:px|pt|rem))/g)) {
      sizeOffenders.push(`${name}: ${m[0]}`);
    }
  }
  check('no literal font-size anywhere', sizeOffenders.length === 0,
    sizeOffenders.slice(0, 6).join(' | '));

  // A literal border-radius. 50% is allowed: it is a circle, which no corner token can express.
  const radiusOffenders = [];
  for (const { name, css } of styles) {
    for (const m of css.matchAll(/border-radius:\s*([^;}]+)/g)) {
      const value = m[1].trim();
      if (value === '50%') continue;
      // Multi-value shorthands are fine as long as each corner is a token or a bare 0.
      const parts = value.split(/\s+/);
      if (parts.every((p) => p.startsWith('var(--r-') || p === '0' || p === '0px')) continue;
      radiusOffenders.push(`${name}: border-radius: ${value}`);
    }
  }
  check('no literal border-radius anywhere', radiusOffenders.length === 0,
    radiusOffenders.slice(0, 6).join(' | '));

  // A literal font-weight. `inherit`, `bold` and `normal` are keywords rather than a point on
  // the scale, and the variable font makes a numeric literal the thing worth catching.
  const weightOffenders = [];
  for (const { name, css } of styles) {
    for (const m of css.matchAll(/font-weight:\s*(\d+)/g)) {
      weightOffenders.push(`${name}: ${m[0]}`);
    }
  }
  check('no literal font-weight anywhere', weightOffenders.length === 0,
    weightOffenders.slice(0, 6).join(' | '));
}

/* --------------------------------------------- the figures, which are not CSS */

suite('design — the drawn figures use the scale too');
{
  /*
   * This suite originally looked only at stylesheets, and the previous pass reported that no
   * off-scale size remained anywhere in the project. That was true of the CSS and false of the
   * app: the SVG figures set size as a presentation attribute from JavaScript, and they were
   * still carrying 11px and 11.5px -- the exact sizes the pass claimed to have removed, on the
   * axis labels of a teaching course. A check that cannot see where the text actually comes
   * from will keep certifying that.
   *
   * These attributes take var() the same way fill and font-family already did, so there is no
   * reason for a number to appear here.
   */
  const jsFiles = readdirSync(join(ROOT, 'js')).filter((f) => f.endsWith('.js'));
  const offenders = [];
  let drawn = 0;
  for (const f of jsFiles) {
    const src = readFileSync(join(ROOT, 'js', f), 'utf8');
    for (const m of src.matchAll(/font-size\s*=\s*["']([^"']+)["']/g)) {
      drawn++;
      if (!m[1].includes('var(--t-')) offenders.push(`js/${f}: font-size="${m[1]}"`);
    }
    // The same trap in a style string rather than an attribute.
    for (const m of src.matchAll(/font-size:\s*([0-9.]+(?:px|pt))/g)) {
      offenders.push(`js/${f}: ${m[0]}`);
    }
  }
  check('the drawing code sets some sizes at all', drawn > 0, `found ${drawn}`);
  check('every drawn font-size comes from the scale', offenders.length === 0,
    offenders.slice(0, 8).join(' | '));
}

/* ------------------------------------------------------------- the fonts */

suite('design — the families are loaded where they are used');
{
  const app = read('css/app.css');
  check('the sans stack leads with Inter', /--sans:\s*Inter,/.test(app));
  check('the mono stack leads with JetBrains Mono', /--mono:\s*"JetBrains Mono",/.test(app));

  // A stack whose first choice fails should cost weight, not legibility.
  const sans = app.match(/--sans:([^;]+);/)[1];
  const mono = app.match(/--mono:([^;]+);/)[1];
  check('the sans stack ends in a generic family', /sans-serif\s*$/.test(sans.trim()));
  check('the mono stack ends in a generic family', /monospace\s*$/.test(mono.trim()));

  // Every page that uses the stylesheet has to actually fetch the faces, or it silently
  // renders in the fallback and the whole scale is tuned for the wrong metrics.
  const using = htmlFiles.filter((f) => read(f).includes('css/app.css'));
  check('more than one page uses the shared stylesheet', using.length > 1);
  for (const f of using) {
    const html = read(f);
    const link = html.match(/fonts\.googleapis\.com\/css2[^"']*/);
    check(`${f} requests both families`,
      !!link && link[0].includes('Inter') && link[0].includes('JetBrains+Mono'),
      link ? link[0] : 'no Google Fonts link');
  }
}

/* --------------------------------------------------------- the dark-mode fix */

suite('design — the dark-mode weight correction is undone in light mode');
{
  const app = read('css/app.css');

  // Light text on a dark field blooms and reads thinner, so the body weight is nudged up.
  // Dark text on white does not, so inheriting that nudge would make light mode look heavy.
  //
  // Slice by counting braces rather than by matching indentation: a regex anchored on
  // "\n  }" passes until someone reindents the file, and then fails for a reason that has
  // nothing to do with what this test is about.
  function blockAfter(source, marker) {
    const start = source.indexOf(marker);
    if (start === -1) return null;
    const open = source.indexOf('{', start);
    if (open === -1) return null;
    let depth = 0;
    for (let i = open; i < source.length; i++) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
    }
    return null;
  }

  const root = blockAfter(app, ':root');
  const light = blockAfter(app, ':root[data-theme="light"]');
  check('both blocks are found', !!root && !!light);

  const bodyIn = (block) => Number((String(block).match(/--w-body:\s*(\d+)/) || [])[1]);
  const darkWeight = bodyIn(root);
  const lightWeight = bodyIn(light);

  check('dark mode runs the body above 400', darkWeight > 400, `got ${darkWeight}`);
  check('light mode puts it back to 400', lightWeight === 400, `got ${lightWeight}`);
  check('the correction is a nudge, not a jump', darkWeight - lightWeight <= 50,
    `got ${darkWeight} vs ${lightWeight}`);

  /*
   * The top highlight separates a card from the page on a dark field, and is invisible on a
   * white one, so light mode paints nothing. It must still be a SHADOW, never the keyword
   * 'none'.
   *
   * Every surface here is written `box-shadow: var(--elev-N), var(--edge)`. box-shadow is a
   * comma-separated list and 'none' is only legal as the entire value, so '--edge: none'
   * produced '<shadow>, none' -- invalid, and the browser threw away the whole declaration.
   * Light mode silently lost every elevation, and because .btn:focus-visible pairs its ring
   * with 'outline: none' in a separate declaration that survived, buttons lost their visible
   * keyboard focus entirely. This test asserted '--edge: none' at the time, so it certified
   * the bug. The invariant is about composition, not about which value looks right.
   */
  const edgeOf = (block) => (String(block).match(/--edge:\s*([^;]+);/) || [])[1];
  for (const [mode, block] of [['dark', root], ['light', light]]) {
    const v = (edgeOf(block) || '').trim();
    check(`${mode} mode defines --edge`, !!v);
    check(`${mode} mode's --edge is a shadow, not the keyword none`,
      v !== 'none', `got \`${v}\`, which voids every box-shadow list it appears in`);
    check(`${mode} mode's --edge is an inset`, /^inset\b/.test(v), `got \`${v}\``);
  }
  // Dark paints a real highlight; light paints a transparent placeholder.
  check('dark mode actually paints the highlight', /rgba\(255/.test(edgeOf(root)));
  check('light mode paints nothing visible',
    /transparent|rgba\([^)]*,\s*0\s*\)/.test(edgeOf(light)), edgeOf(light));
}

/* ------------------------------------------------------------ contrast */

suite('design — both palettes meet WCAG AA');
{
  /*
   * This suite exists because the light palette shipped broken and nothing noticed. The light
   * block overrode the surfaces and the text but NOT --accent, --good, --ok, --weak or --bad,
   * so five colours picked against a #0c0f16 field were being painted on a #f6f7fb one. They
   * measured 1.74 to 3.22 against the 4.5 they needed: every verdict, confidence badge and
   * warning failed AA for anyone whose system is set to light. Dark mode measured 5.45 to
   * 10.32 throughout, which is exactly why reading one palette told us nothing about the other.
   *
   * Ratios are computed from the stylesheet, so the numbers below are the shipped ones.
   */
  const app = read('css/app.css');

  function blockAfter(source, marker) {
    const start = source.indexOf(marker);
    if (start === -1) return null;
    const open = source.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < source.length; i++) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
    }
    return null;
  }
  const tokensIn = (block) => {
    const out = {};
    for (const m of String(block).matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
      out[m[1]] = m[2];
    }
    return out;
  };

  const toRgb = (h) => { h = h.replace('#', '');
    if (h.length === 3) h = [...h].map((c) => c + c).join('');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
  const lum = (h) => { const [r, g, b] = toRgb(h).map((c) => {
      c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b);
    return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100; };

  const dark = tokensIn(blockAfter(app, ':root'));
  const lightOverrides = tokensIn(blockAfter(app, ':root[data-theme="light"]'));
  // Light inherits anything it does not override -- which was the whole bug.
  const light = Object.assign({}, dark, lightOverrides);

  for (const [mode, t] of [['dark', dark], ['light', light]]) {
    for (const surface of ['bg', 'card', 'card-2']) {
      for (const ink of ['text', 'muted', 'accent', 'good', 'ok', 'weak', 'bad']) {
        if (!t[ink] || !t[surface]) { check(`${mode}: ${ink} and ${surface} are defined`, false); continue; }
        const r = ratio(t[ink], t[surface]);
        check(`${mode}: ${ink} on ${surface} reaches 4.5:1`, r >= 4.5,
          `measured ${r}:1 (${t[ink]} on ${t[surface]})`);
      }
    }
  }

  // The primary button paints white on a fill, so the fill is what must carry the contrast --
  // not --accent, which is a text colour and only reaches 3.16 behind white.
  for (const name of ['accent-fill', 'accent-fill-hover']) {
    const v = dark[name];
    check(`--${name} exists`, !!v);
    if (v) check(`white on --${name} reaches 4.5:1`, ratio('#ffffff', v) >= 4.5,
      `measured ${ratio('#ffffff', v)}:1`);
  }
  check('the button fill is not the link accent',
    dark['accent-fill'] !== dark.accent);
}

/* ---------------------------------------------------------- focus and state */

suite('design -- focus and severity are always visible');
{
  const app = read('css/app.css').replace(/\/\*[\s\S]*?\*\//g, '');

  // Buttons lost their ring twice: once to an invalid shadow, once to a variant's shadow: none.
  const btnFocus = [...app.matchAll(/([^{}]*\.btn[^{}]*:focus-visible[^{}]*)\{([^}]*)\}/g)].map((m) => m[2]);
  check('no button focus rule removes the outline',
    btnFocus.every((b) => !/outline:\s*(none|0)/.test(b)), btnFocus.join(' | '));
  check('a real outline is declared for focused buttons',
    /button:focus-visible[^{]*\{[^}]*outline:\s*2px solid var\(--accent\)/.test(app));
  check('the input ring has a solid layer, not only a faint halo',
    /--ring:\s*0 0 0 \d+px var\(--accent\)\s*,/.test(app));

  /*
   * The integrity panel asked for .callout.bad and the replay for .callout.good, and neither
   * existed, so the worst verdict on the page was painted in the neutral blue. Every tone a
   * panel can ask for has to be one the stylesheet knows.
   */
  const js = readdirSync(new URL('../js/', import.meta.url)).filter((f) => f.endsWith('.js'))
    .map((f) => read('js/' + f)).join('\n');
  const tones = new Set([...js.matchAll(/class="callout (\w+)"/g)].map((m) => m[1]));
  for (const m of read('js/integrity.js').matchAll(/cls: '(\w+)', headline/g)) tones.add(m[1]);
  check('the panels were actually read', tones.has('warn') && tones.has('bad'), [...tones].join(', '));
  for (const t of tones) {
    check('.callout.' + t + ' is defined', app.includes('.callout.' + t + ' {'));
  }
}

suite('design -- the result asks its questions in order');
{
  const ui = read('js/ui.js');
  const body = ui.slice(ui.indexOf('function resultSections'), ui.indexOf('function renderJump'));
  const at = (s) => { const i = body.indexOf(s); return i === -1 ? Infinity : i; };
  check('the verdict comes first', at('renderVerdict(') < at('renderFlags('));
  check('risk flags come before any yield panel',
    at('renderFlags(') < at('renderGoalRange(') && at('renderFlags(') < at('LP.profit.render('));
  check('the three goals are in numerical order',
    at('renderGoalRange(') < at('renderGoalVR(') && at('renderGoalVR(') < at('renderGoalFeesVsIl('));

  // Every in-page link the result emits has to land on something it also emits.
  const ids = new Set([...ui.matchAll(/id="(goal-\w+)"/g)].map((m) => m[1])
    .concat([...body.matchAll(/id: '(\w+)'/g)].map((m) => 'sec-' + m[1])));
  const wanted = [...ui.matchAll(/to: '(goal-\w+)'/g)].map((m) => m[1])
    .concat([...ui.matchAll(/href="#([a-z]+-[a-z]+)"/g)].map((m) => m[1]));
  check('jump targets were found', ids.size >= 9 && wanted.length >= 4, [...ids].join(', '));
  check('every jump link has a target', wanted.every((w) => ids.has(w)),
    wanted.filter((w) => !ids.has(w)).join(', '));
}

suite('design -- one identity on every page');
{
  const navOf = (f) => (read(f).match(/<nav class="topnav"[\s\S]*?<\/nav>/) || [''])[0];
  // Academy and docs had their own header, so moving to them lost the rest of the site.
  const links = (f) => [...navOf(f).matchAll(/href="([^"]+)"/g)].map((m) => m[1]).join(' ');
  const first = links(htmlFiles[0]);
  for (const f of htmlFiles) {
    check(f + ' carries the shared navigation', links(f) === first && first.split(' ').length === htmlFiles.length, links(f));
    check(f + ' marks itself as the current page',
      new RegExp('href="' + f + '" aria-current="page"').test(navOf(f)) && (navOf(f).match(/aria-current/g) || []).length === 1);
    check(f + ' applies the chosen theme before it paints',
      read(f).indexOf('js/theme.js') > 0 && read(f).indexOf('js/theme.js') < read(f).indexOf('<body'));
    check(f + ' is set in Inter and asks for no second heading face',
      /family=Inter:wght@400\.\.700/.test(read(f)) && !/Archivo/.test(read(f)));
  }
  check('no label is set in capitals', styles.every((s) => !/text-transform:\s*uppercase/.test(s.css)),
    styles.filter((s) => /text-transform:\s*uppercase/.test(s.css)).map((s) => s.name).join(', '));
}

report();
