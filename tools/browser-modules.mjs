/*
 * Load the app's browser modules into a Node process.
 *
 * js/*.js are classic scripts that hang themselves off window.LP -- no imports, no exports, so
 * `import` cannot reach them. They run in a vm context with a fake window instead, which is
 * exactly what test/harness.mjs has always done. This exists because a second consumer appeared:
 * the scheduled alert check needs the arbitrage-bleed maths, and the alternative was to write
 * sigma-squared-over-eight a second time in Node.
 *
 * That alternative is the thing to avoid. Two implementations of a formula do not stay equal.
 * The one in js/lvr.js is the one the site shows, the handbook documents and 73 checks cover; an
 * alert that quietly disagreed with the page it links to would be worse than no alert. So the
 * alert runner evaluates the shipped code, and there is nothing to keep in step.
 *
 * Node-side only. Nothing under api/ may import this: those are bundled as isolated serverless
 * functions and js/ is not traced into them, so the readFileSync would fail at runtime rather
 * than at build time.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/*
 * Dependency order matters: each script reads LP members the earlier ones defined. This is the
 * order the pages load them in, which is the order that is known to work.
 */
export const DEFAULT_MODULES = [
  'util', 'parse', 'fees', 'backtest', 'swap', 'analyze', 'model', 'lvr', 'vol', 'llama', 'positions'
];

/**
 * @param {string[]} files  module basenames from js/, without the extension
 * @param {object}   opts   fetch: a stub for code paths behind the network
 * @returns the populated window.LP
 */
export function loadBrowserModules(files = DEFAULT_MODULES, opts = {}) {
  // No network unless a caller supplies one, so a module cannot reach out during load.
  const fetchImpl = opts.fetch || (async () => { throw new Error('network disabled'); });
  const sandbox = {
    console, Math, Date, JSON, parseFloat, parseInt, Number, String, Object, Array,
    Map, Set, isNaN, isFinite, URL, Promise, setTimeout, performance, AbortSignal, fetch: fetchImpl
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  for (const f of files) {
    vm.runInContext(readFileSync(join(ROOT, 'js', `${f}.js`), 'utf8'), ctx,
      { filename: `js/${f}.js` });
  }
  return ctx.window.LP;
}

/**
 * Load the modules and hand LP.vol the committed volatility table.
 *
 * Returns `{ LP, vol }` where vol is null when the table is missing or unreadable. A caller that
 * gets null must say so rather than carry on: every bleed figure depends on this file, and an
 * absent table is indistinguishable from a calm market if it is treated as zero.
 */
export function loadWithVolTable(files, opts) {
  const LP = loadBrowserModules(files, opts);
  let vol = null;
  try {
    const doc = JSON.parse(readFileSync(join(ROOT, 'data', 'token-vol.json'), 'utf8'));
    vol = LP.vol.load(doc) ? LP.vol : null;
  } catch { vol = null; }
  return { LP, vol };
}
