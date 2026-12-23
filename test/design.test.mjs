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
    't-xl', 't-2xl', 't-3xl', 't-4xl', 't-5xl'].every(declared));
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
    sizes.length === 10 && Math.min(...sizes) === 14,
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
  const light = blockAfter(app, '@media (prefers-color-scheme: light)');
  check('both blocks are found', !!root && !!light);

  const bodyIn = (block) => Number((String(block).match(/--w-body:\s*(\d+)/) || [])[1]);
  const darkWeight = bodyIn(root);
  const lightWeight = bodyIn(light);

  check('dark mode runs the body above 400', darkWeight > 400, `got ${darkWeight}`);
  check('light mode puts it back to 400', lightWeight === 400, `got ${lightWeight}`);
  check('the correction is a nudge, not a jump', darkWeight - lightWeight <= 50,
    `got ${darkWeight} vs ${lightWeight}`);

  // The top highlight is what separates a card from the page on a dark field. On a white
  // card it is invisible, so light mode drops it and lets the shadow carry the elevation.
  check('light mode drops the top highlight', /--edge:\s*none/.test(light));
  check('dark mode has one', /--edge:\s*inset/.test(root));
}

report();
