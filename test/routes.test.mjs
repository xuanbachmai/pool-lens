/*
 * Every API route, invoked the way Vercel invokes it.
 *
 * This suite exists because of a specific bug it would have caught on the day it was written.
 * api/auth.js called safeEqual() -- a helper that lives in lib/session.js and was never
 * exported. Sign-in verification therefore threw ReferenceError on every single correct code,
 * and had done since the feature shipped. The existing auth suite had 28 passing checks and
 * missed it completely, because it imported lib/session.js and exercised the HMAC primitives
 * directly. The primitives were fine. Nothing ever loaded the handler that used them.
 *
 * So the rule here is: load the real module, call the real default export, and walk the
 * branches -- INCLUDING THE SUCCESS PATH. Every check below that asserts a 4xx was already
 * passing before the fix; only "a correct code signs the user in" was red. A suite made only of
 * rejection cases is a suite that confirms the door is locked without checking it has a key.
 *
 * The req/res pair mimics the Node-style objects Vercel hands a serverless function: req.query
 * already parsed, req.body already JSON-decoded, and res.status().json() chained.
 */
import { suite, check, report } from './harness.mjs';
import {
  codeFor, verifyCode, issueSession, currentWindow, WINDOW_SECONDS
} from '../lib/session.js';

const SECRET = 'test-secret-long-enough-to-pass';
const EMAIL = 'reader@example.com';

/* ------------------------------------------------------------------ doubles */

/** A res that records what the handler did to it instead of writing to a socket. */
function mockRes() {
  return {
    statusCode: null,
    payload: null,
    headers: {},
    status(c) { this.statusCode = c; return this; },
    json(o) { this.payload = o; return this; },
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
  };
}

const mockReq = (over = {}) => ({ method: 'GET', query: {}, headers: {}, body: {}, ...over });

/*
 * No test here is allowed to touch the network.
 *
 * The first draft of this suite did, and passed -- the proxy checks were quietly calling Merkl
 * and Pendle for real, which makes a unit suite fail whenever a third party has a bad afternoon
 * and makes it pass for reasons that have nothing to do with this code. Worse, it hid the thing
 * actually worth asserting: not what the upstream replies, but what URL this code builds. So
 * fetch is replaced with a recorder, and the recorded URLs are the evidence.
 */
const calls = [];
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), init });
  return {
    ok: true,
    status: 200,
    json: async () => (/pendle/.test(String(url)) ? { results: [], total: 0 } : [])
  };
};
const recorded = () => calls.splice(0, calls.length).map((c) => c.url);

const cookieFor = (email) =>
  'pl_session=' + encodeURIComponent(issueSession(SECRET, email));

/**
 * Call a handler and report how it ended. A throw is the thing this suite is for, so it is
 * captured rather than allowed to abort the run -- one broken route should not hide the others.
 */
async function invoke(handler, req) {
  const res = mockRes();
  try {
    await handler(req, res);
    return { res, threw: null };
  } catch (err) {
    return { res, threw: `${err.constructor.name}: ${err.message}` };
  }
}

/**
 * Import a route, telling a broken route apart from a broken checkout.
 *
 * A failure inside node_modules means the install is incomplete or the files are not readable
 * (on this project's OneDrive working copy, dependencies dehydrate into placeholders). That is
 * not a verdict on the route, so it is reported as unavailable rather than failed. A failure
 * that names the route's own code, or one of its ../lib imports, is a real defect: a module
 * that will not link will not deploy.
 */
async function loadRoute(name) {
  try {
    return { handler: (await import(`../api/${name}.js`)).default, error: null };
  } catch (err) {
    const msg = String(err?.message || err);
    const environmental = /node_modules/.test(msg) || /node_modules/.test(String(err?.stack || ''));
    return { handler: null, error: msg, environmental };
  }
}

/* -------------------------------------------------------------------- auth */

suite('routes — sign-in refuses what it should');

process.env.AUTH_SECRET = SECRET;
delete process.env.VERCEL;          // so the no-mail-provider branch is the local one
delete process.env.RESEND_API_KEY;

const auth = await loadRoute('auth');
check('api/auth.js loads', !!auth.handler, auth.error || '');

if (auth.handler) {
  const h = auth.handler;

  const post = await invoke(h, mockReq({ method: 'PUT', query: { action: 'request' } }));
  check('a non-POST verb is refused', post.res.statusCode === 405, post.threw || `got ${post.res.statusCode}`);
  check('and it says which verb to use', post.res.headers.allow === 'POST');

  const badEmail = await invoke(h, mockReq({
    method: 'POST', query: { action: 'request' }, body: { email: 'not-an-address' } }));
  check('a malformed address is refused', badEmail.res.statusCode === 400,
    badEmail.threw || `got ${badEmail.res.statusCode}`);

  const badAction = await invoke(h, mockReq({
    method: 'POST', query: { action: 'teleport' }, body: { email: EMAIL } }));
  check('an unknown action is refused', badAction.res.statusCode === 400,
    badAction.threw || `got ${badAction.res.statusCode}`);

  const shortCode = await invoke(h, mockReq({
    method: 'POST', query: { action: 'verify' }, body: { email: EMAIL, code: '123' } }));
  check('a code that is not six digits is refused', shortCode.res.statusCode === 400,
    shortCode.threw || `got ${shortCode.res.statusCode}`);

  const wrongCode = await invoke(h, mockReq({
    method: 'POST', query: { action: 'verify' }, body: { email: EMAIL, code: '000000' } }));
  check('a wrong code is refused with 401', wrongCode.res.statusCode === 401,
    wrongCode.threw || `got ${wrongCode.res.statusCode}`);

  /* ---------------------------------------------------------------- the gap */

  suite('routes — and lets through what it should');

  /*
   * The check that was missing. Everything above answers 4xx by rejecting early, so every one
   * of them passed while the handler was incapable of ever signing anyone in.
   */
  const right = await invoke(h, mockReq({
    method: 'POST',
    query: { action: 'verify' },
    body: { email: EMAIL, code: codeFor(SECRET, EMAIL, currentWindow()) }
  }));
  check('a correct code does not throw', right.threw === null, right.threw || '');
  check('a correct code signs the user in', right.res.statusCode === 200,
    right.threw || `got ${right.res.statusCode}`);
  check('and the response names the address', right.res.payload?.email === EMAIL);
  check('and a session cookie is set', /^pl_session=/.test(right.res.headers['set-cookie'] || ''));
  check('the cookie is httpOnly', /HttpOnly/.test(right.res.headers['set-cookie'] || ''));
  check('the cookie is SameSite=Lax', /SameSite=Lax/.test(right.res.headers['set-cookie'] || ''));

  // A code issued just before the window rolled over must still work.
  const previous = await invoke(h, mockReq({
    method: 'POST',
    query: { action: 'verify' },
    body: { email: EMAIL, code: codeFor(SECRET, EMAIL, currentWindow() - 1) }
  }));
  check('a code from the previous window still works', previous.res.statusCode === 200,
    previous.threw || `got ${previous.res.statusCode}`);

  // One window further back is outside the tolerance and must not.
  const stale = await invoke(h, mockReq({
    method: 'POST',
    query: { action: 'verify' },
    body: { email: EMAIL, code: codeFor(SECRET, EMAIL, currentWindow() - 2) }
  }));
  check('a code two windows old does not', stale.res.statusCode === 401,
    stale.threw || `got ${stale.res.statusCode}`);

  // Another address's code must not verify this one, even in the right window.
  const other = await invoke(h, mockReq({
    method: 'POST',
    query: { action: 'verify' },
    body: { email: EMAIL, code: codeFor(SECRET, 'someone.else@example.com', currentWindow()) }
  }));
  check('a code minted for another address is refused', other.res.statusCode === 401,
    other.threw || `got ${other.res.statusCode}`);

  suite('routes — session state');

  const anon = await invoke(h, mockReq({ query: { action: 'me' } }));
  check('me reports nobody when there is no cookie', anon.res.payload?.signedIn === false,
    anon.threw || '');

  const known = await invoke(h, mockReq({
    query: { action: 'me' }, headers: { cookie: cookieFor(EMAIL) } }));
  check('me reports the address when the cookie is valid', known.res.payload?.email === EMAIL,
    known.threw || '');

  const forged = await invoke(h, mockReq({
    query: { action: 'me' },
    headers: { cookie: 'pl_session=' + encodeURIComponent(issueSession('a-different-secret', EMAIL)) }
  }));
  check('a cookie signed with another secret is not honoured',
    forged.res.payload?.signedIn === false, forged.threw || '');

  const out = await invoke(h, mockReq({ query: { action: 'signout' } }));
  check('signout clears the cookie', /Max-Age=0/.test(out.res.headers['set-cookie'] || ''),
    out.threw || '');

  suite('routes — sign-in without configuration');

  const saved = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = 'short';
  const weak = await invoke(h, mockReq({
    method: 'POST', query: { action: 'verify' }, body: { email: EMAIL, code: '000000' } }));
  check('a too-short AUTH_SECRET refuses rather than signing people in',
    weak.res.statusCode === 500, weak.threw || `got ${weak.res.statusCode}`);

  delete process.env.AUTH_SECRET;
  const none = await invoke(h, mockReq({ query: { action: 'me' } }));
  check('an absent AUTH_SECRET refuses rather than throwing', none.res.statusCode === 500,
    none.threw || `got ${none.res.statusCode}`);
  process.env.AUTH_SECRET = saved;
}

/* ------------------------------------------------------------ the proxies */

suite('routes — the proxies refuse to be an open relay');

for (const name of ['merkl', 'pendle']) {
  const route = await loadRoute(name);
  check(`api/${name}.js loads`, !!route.handler, route.error || '');
  if (!route.handler) continue;
  const h = route.handler;

  const verb = await invoke(h, mockReq({ method: 'POST', query: { chainId: '1' } }));
  check(`${name}: a non-GET verb is refused`, verb.res.statusCode === 405,
    verb.threw || `got ${verb.res.statusCode}`);

  const absent = await invoke(h, mockReq({ query: {} }));
  check(`${name}: a missing chainId is refused`, absent.res.statusCode === 400,
    absent.threw || `got ${absent.res.statusCode}`);

  // The point of the allowlist: an id the upstream has never heard of never leaves this process.
  const unknown = await invoke(h, mockReq({
    query: { chainId: '99999', identifier: '0x' + 'a'.repeat(40) } }));
  check(`${name}: an unlisted chain is refused`, unknown.res.statusCode === 400,
    unknown.threw || `got ${unknown.res.statusCode}`);

  /*
   * parseInt('1abc') is 1, so without a strict digit test a mangled chainId is answered with
   * chain 1's data instead of an error. That was never an injection -- a Number is interpolated
   * into the upstream URL, never the raw string -- but a confident wrong answer is its own bug.
   */
  recorded();
  const lenient = await invoke(h, mockReq({
    query: { chainId: '1@evil.test/', identifier: '0x' + 'a'.repeat(40) } }));
  check(`${name}: a chainId with a host glued to it is refused, not read as chain 1`,
    lenient.res.statusCode === 400, lenient.threw || `got ${lenient.res.statusCode}`);
  check(`${name}: and nothing was sent upstream`, recorded().length === 0);

  const typo = await invoke(h, mockReq({
    query: { chainId: '1abc', identifier: '0x' + 'a'.repeat(40) } }));
  check(`${name}: a typo'd chainId is refused rather than silently answered`,
    typo.res.statusCode === 400, typo.threw || `got ${typo.res.statusCode}`);
}

suite('routes — the proxies build the upstream URL from validated parts only');

/*
 * The invariant worth asserting is the URL this code constructs, not the reply it gets. These
 * read the recorder, so they say something about this repository rather than about Merkl's
 * uptime.
 */
{
  const m = await loadRoute('merkl');
  if (m.handler) {
    recorded();
    const addr = '0x' + 'ab'.repeat(20);
    const ok = await invoke(m.handler, mockReq({ query: { chainId: '8453', identifier: addr } }));
    const urls = recorded();
    check('merkl: a valid request reaches the upstream once', urls.length === 1,
      ok.threw || `sent ${urls.length}`);
    check('merkl: the host is Merkl and nothing else',
      /^https:\/\/api\.merkl\.xyz\//.test(urls[0] || ''), urls[0] || '');
    check('merkl: the chain id in the URL is bare digits',
      /[?&]chainId=\d+(&|$)/.test(urls[0] || ''), urls[0] || '');
    check('merkl: the identifier in the URL is a bare address',
      /[?&]identifier=0x[0-9a-f]{40}(&|$)/.test(urls[0] || ''), urls[0] || '');
    check('merkl: it answers 200 on a clean request', ok.res.statusCode === 200,
      ok.threw || `got ${ok.res.statusCode}`);
    check('merkl: and sets an edge cache header',
      /s-maxage=\d+/.test(ok.res.headers['cache-control'] || ''));
  }

  const p = await loadRoute('pendle');
  if (p.handler) {
    recorded();
    const ok = await invoke(p.handler, mockReq({ query: { chainId: '8453' } }));
    const urls = recorded();
    check('pendle: a valid request reaches the upstream', urls.length >= 1,
      ok.threw || `sent ${urls.length}`);
    check('pendle: the host is Pendle and nothing else',
      /^https:\/\/api-v2\.pendle\.finance\//.test(urls[0] || ''), urls[0] || '');
    check('pendle: the chain id sits in the path as bare digits',
      /\/core\/v1\/\d+\/markets\?/.test(urls[0] || ''), urls[0] || '');
    check('pendle: an empty page stops the walk rather than paging to the cap',
      urls.length === 1, `sent ${urls.length}`);
    check('pendle: it answers 200 on a clean request', ok.res.statusCode === 200,
      ok.threw || `got ${ok.res.statusCode}`);
  }
}

suite('routes — merkl validates the pool address');

const merkl = await loadRoute('merkl');
if (merkl.handler) {
  for (const [label, identifier] of [
    ['an absent identifier', undefined],
    ['a short address', '0xabc'],
    ['an address with a path appended', '0x' + 'a'.repeat(40) + '/../../v4/users'],
    ['an address with a query appended', '0x' + 'a'.repeat(40) + '&chainId=1'],
    ['a non-hex address', '0x' + 'z'.repeat(40)]
  ]) {
    const r = await invoke(merkl.handler, mockReq({ query: { chainId: '1', identifier } }));
    check(`merkl: ${label} is refused`, r.res.statusCode === 400,
      r.threw || `got ${r.res.statusCode}`);
  }
}

/* ----------------------------------------------------------------- the ask */

suite('routes — the paid endpoint stays shut');

const ask = await loadRoute('ask');
if (!ask.handler && ask.environmental) {
  // Not a pass and not a failure: the route was never reached. Stated out loud so a silent
  // skip cannot be mistaken for a green check.
  console.log('  ..   api/ask.js could not be loaded from node_modules in this checkout, so\n' +
              '       its branches were not exercised here. CI installs fresh and does run them.');
} else {
  check('api/ask.js loads', !!ask.handler, ask.error || '');
}

if (ask.handler) {
  const h = ask.handler;
  process.env.AUTH_SECRET = SECRET;
  const savedKey = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;

  const verb = await invoke(h, mockReq({ method: 'GET' }));
  check('a non-POST verb is refused', verb.res.statusCode === 405,
    verb.threw || `got ${verb.res.statusCode}`);

  /*
   * The one gate in this app that is a lock rather than a product boundary: every call past it
   * spends the operator's credits.
   */
  const anon = await invoke(h, mockReq({ method: 'POST', body: { query: 'safe stablecoin pools' } }));
  check('an unauthenticated caller is refused', anon.res.statusCode === 401,
    anon.threw || `got ${anon.res.statusCode}`);
  check('and is told why', anon.res.payload?.error === 'signin_required');

  const forged = await invoke(h, mockReq({
    method: 'POST',
    headers: { cookie: 'pl_session=' + encodeURIComponent(issueSession('wrong-secret', EMAIL)) },
    body: { query: 'safe stablecoin pools' }
  }));
  check('a forged session does not open it', forged.res.statusCode === 401,
    forged.threw || `got ${forged.res.statusCode}`);

  // Signed in but unconfigured: must report setup, not attempt a call with no key.
  const noKey = await invoke(h, mockReq({
    method: 'POST', headers: { cookie: cookieFor(EMAIL) }, body: { query: 'safe stables' } }));
  check('a missing API key reports setup rather than failing', noKey.res.statusCode === 501,
    noKey.threw || `got ${noKey.res.statusCode}`);

  // Input limits are checked after the gate, so they need a session to reach.
  process.env.ANTHROPIC_API_KEY = 'sk-ant-placeholder-never-used';
  const empty = await invoke(h, mockReq({
    method: 'POST', headers: { cookie: cookieFor(EMAIL) }, body: { query: '   ' } }));
  check('an empty question is refused', empty.res.statusCode === 400,
    empty.threw || `got ${empty.res.statusCode}`);

  const huge = await invoke(h, mockReq({
    method: 'POST', headers: { cookie: cookieFor(EMAIL) }, body: { query: 'x'.repeat(5000) } }));
  check('an overlong question is refused before it is billed', huge.res.statusCode === 400,
    huge.threw || `got ${huge.res.statusCode}`);

  if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = savedKey;
}

/* --------------------------------------------------- the helper underneath */

suite('routes — verifyCode owns the protocol, not the route');

check('a correct code verifies', verifyCode(SECRET, EMAIL, codeFor(SECRET, EMAIL, currentWindow())));
check('the previous window verifies',
  verifyCode(SECRET, EMAIL, codeFor(SECRET, EMAIL, currentWindow() - 1)));
check('two windows back does not',
  !verifyCode(SECRET, EMAIL, codeFor(SECRET, EMAIL, currentWindow() - 2)));
check('the next window does not, so a clock skew cannot mint a code early',
  !verifyCode(SECRET, EMAIL, codeFor(SECRET, EMAIL, currentWindow() + 1)));
check('another address does not',
  !verifyCode(SECRET, EMAIL, codeFor(SECRET, 'other@example.com', currentWindow())));
check('another secret does not',
  !verifyCode(SECRET, EMAIL, codeFor('a-different-secret', EMAIL, currentWindow())));
check('a non-numeric code does not', !verifyCode(SECRET, EMAIL, 'abcdef'));
check('an empty code does not', !verifyCode(SECRET, EMAIL, ''));
check('null does not', !verifyCode(SECRET, EMAIL, null));
check('a five-digit code does not', !verifyCode(SECRET, EMAIL, '12345'));

// Spaces and dashes are what people paste out of a mail client; those should still work.
const live = codeFor(SECRET, EMAIL, currentWindow());
check('a code pasted with spaces still verifies',
  verifyCode(SECRET, EMAIL, live.slice(0, 3) + ' ' + live.slice(3)));

// A seven-digit string must not be truncated into a match.
check('a longer string containing the code does not verify',
  !verifyCode(SECRET, EMAIL, live + '7'));

check('the window is ten minutes', WINDOW_SECONDS === 600);

report();
