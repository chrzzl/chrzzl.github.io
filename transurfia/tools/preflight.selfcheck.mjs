// Offline self-check for the startup preflight.
//
//   node tools/preflight.selfcheck.mjs
//
// preflight.js keeps its platform sniffing (detect) apart from its decision
// (evaluate) precisely so the decision can be checked here: evaluate() is a
// pure function from an environment description to either null or a report, so
// every combination of browser capabilities can be enumerated without owning
// the browsers.
//
// What this canNOT check is detect() against real browsers — whether a
// particular locked-down Chrome really does refuse a webgl2 context. That is a
// claim about browsers and only browsers can settle it. It also cannot check that the error screen looks right, only
// that the right one is chosen.
//
// The script is loaded in a sandbox with a fake window, which doubles as a test
// that it parses and runs as a classic ES5 script — if someone later
// modernises an arrow function into it, this fails loudly rather than silently
// on the old browsers it exists to serve.

import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let failures = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// --- a browser, roughly -----------------------------------------------------

// A browser, modelled closely enough to matter.
//
// `media` is an explicit map of media query -> matches. The preflight asks no
// media queries any more, and an unknown query throws rather than guessing, so
// one creeping back in fails here first.
function fakeBrowser({
  touchPoints = 0,
  media = {},
  webgl2 = true,
  modules = true,
  userAgent = '',
  uaDataMobile = undefined,
  uaDataPlatform = undefined,
  search = '',
} = {}) {
  const blocker = {
    innerHTML: '',
    className: '',
    classList: { remove() {}, add() {} },
    children: [],
    appendChild(child) {
      this.children.push(child);
    },
  };

  const element = (tag) => {
    const node = {
      className: '',
      children: [],
      appendChild(child) {
        this.children.push(child);
      },
      // Enough of a canvas to answer the WebGL2 probe.
      getContext: (name) => (name === 'webgl2' && webgl2 ? { getExtension: () => null } : null),
    };
    // How preflight.js tests for ES module support: a script element in a
    // browser that understands type="module" has a `noModule` property, and one
    // in a browser that does not, does not. The property has to be genuinely
    // absent to simulate the old browser, not merely false.
    if (tag === 'script' && modules) node.noModule = false;
    return node;
  };

  const document = {
    getElementById: (id) => (id === 'blocker' ? blocker : null),
    createElement: element,
    createTextNode: (text) => ({ text }),
  };

  const navigator = { maxTouchPoints: touchPoints, userAgent };
  if (uaDataMobile !== undefined || uaDataPlatform !== undefined) {
    navigator.userAgentData = { mobile: uaDataMobile, platform: uaDataPlatform };
  }

  const window = {
    document,
    navigator,
    location: { search },
    matchMedia: (query) => {
      const key = query.replace(/[()]/g, '').trim();
      if (!(key in media)) {
        throw new Error('the fake browser was not told about "' + query + '"');
      }
      return { matches: media[key] };
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    WebGL2RenderingContext: webgl2 ? function WebGL2RenderingContext() {} : undefined,
  };

  return { window, document, blocker };
}

// ---- the devices that matter ----------------------------------------------
//
// The preflight must admit every one of these: whether a device has a keyboard
// is not something it can tell reliably, so it does not ask (see evaluate() in
// preflight.js). Several of them were turned away by earlier input checks.

const DESKTOP = {
  touchPoints: 0,
  media: { 'pointer: coarse': false, 'pointer: fine': true, 'any-pointer: fine': true },
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130',
  uaDataMobile: false,
  uaDataPlatform: 'Windows',
};

const ANDROID = {
  touchPoints: 5,
  media: { 'pointer: coarse': true, 'pointer: fine': false, 'any-pointer: fine': true },
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130 Mobile',
  uaDataMobile: true,
  uaDataPlatform: 'Android',
};

const IPHONE = {
  touchPoints: 5,
  media: { 'pointer: coarse': true, 'pointer: fine': false, 'any-pointer: fine': false },
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Version/17.0 Safari',
};

// iPadOS claims to be a Mac.
const IPAD = {
  touchPoints: 5,
  media: { 'pointer: coarse': true, 'pointer: fine': false, 'any-pointer: fine': false },
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.0 Safari',
};

// Windows reports a coarse primary pointer on a Surface even with the keyboard
// and trackpad attached.
const SURFACE_WITH_KEYBOARD = {
  touchPoints: 10,
  media: { 'pointer: coarse': true, 'pointer: fine': false, 'any-pointer: fine': true },
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 Edg/130',
  uaDataMobile: false,
  uaDataPlatform: 'Windows',
};

const MAC = {
  touchPoints: 0,
  media: { 'pointer: coarse': false, 'pointer: fine': true, 'any-pointer: fine': true },
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.0 Safari',
};

const DEVICES = { DESKTOP, ANDROID, IPHONE, IPAD, SURFACE_WITH_KEYBOARD, MAC };

function load(browser) {
  const source = readFileSync(new URL('../src/preflight.js', import.meta.url), 'utf8');
  const sandbox = {
    window: browser.window,
    document: browser.document,
    console: { error() {}, log() {}, info() {}, warn() {} },
    Element: { prototype: { requestPointerLock() {} } },
    HTMLScriptElement: undefined,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'preflight.js' });
  return browser.window.Transurfia;
}

console.log('\npreflight');

// --- it is still ES5 --------------------------------------------------------
{
  const source = readFileSync(new URL('../src/preflight.js', import.meta.url), 'utf8');
  const code = source
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');

  check('no arrow functions', !/=>/.test(code));
  check('no template literals', !/`/.test(code));
  check('no let/const', !/\b(let|const)\s+\w+\s*=/.test(code));
  check('parses and runs as a classic script', typeof load(fakeBrowser(DESKTOP)) === 'object');
}

// --- the decision table -----------------------------------------------------

const { evaluate } = load(fakeBrowser(DESKTOP))._internals;
const PREFLIGHT_SOURCE = readFileSync(new URL('../src/preflight.js', import.meta.url), 'utf8');

const ok = {
  modules: true,
  importMaps: true,
  pointerLock: true,
  webgl2: true,
};

const verdict = (overrides) => {
  const report = evaluate({ ...ok, ...overrides });
  return report === null ? 'pass' : report.code;
};

{
  check('a modern desktop passes', verdict({}) === 'pass', verdict({}));

  // Import map support is unknowable on Chrome 89-105, which HAS import maps.
  // Treating that as a failure would turn working browsers away.
  check(
    'unknown import map support still passes',
    verdict({ importMaps: null }) === 'pass',
    verdict({ importMaps: null })
  );

  check('no modules is rejected', verdict({ modules: false }) === 'browser-too-old');
  check(
    'a browser without modules is detected as such',
    load(fakeBrowser({ ...DESKTOP, modules: false }))._internals.detect().modules === false
  );
  check('no import maps is rejected', verdict({ importMaps: false }) === 'browser-too-old');
  check('no WebGL2 is rejected', verdict({ webgl2: false }) === 'no-webgl2');

  // Nothing is rejected for missing input hardware: a browser without pointer
  // lock (a phone) still starts the experience.
  check(
    'a browser with no pointer lock is still admitted',
    verdict({ pointerLock: false }) === 'pass',
    verdict({ pointerLock: false })
  );

  // Only two things can turn anyone away, and both are facts about the browser
  // rather than guesses about the device.
  check(
    'only browser capability can reject',
    ['browser-too-old', 'no-webgl2'].every((code) =>
      PREFLIGHT_SOURCE.includes(`code: '${code}'`)
    ) && (PREFLIGHT_SOURCE.match(/code: '/g) || []).length === 2,
    `${(PREFLIGHT_SOURCE.match(/code: '/g) || []).length} rejection codes in evaluate()`
  );

  // A broken browser is told what is broken, not what device it is.
  check(
    'a phone without WebGL2 hears about WebGL2',
    verdict({ pointerLock: false, webgl2: false }) === 'no-webgl2'
  );

  // Every report has to be worth reading.
  for (const broken of [{ modules: false }, { webgl2: false }]) {
    const report = evaluate({ ...ok, ...broken });
    check(
      `${report.code} has a title and an explanation`,
      report.title.length > 0 && report.lines.length > 0 && report.lines.every((l) => l.length > 20)
    );
  }
}

// --- every device is admitted ----------------------------------------------
{
  for (const [name, profile] of Object.entries(DEVICES)) {
    const api = load(fakeBrowser(profile));
    check(`${name} passes the preflight`, api.ok() === true);
    check(`${name} finds WebGL2`, api._internals.detect().webgl2 === true);
  }
}

// --- the screen -------------------------------------------------------------
{
  // A rejected browser must actually have the overlay rewritten, and the
  // application must be told not to start.
  const browser = fakeBrowser({ ...DESKTOP, webgl2: false });
  const api = load(browser);
  check('a failed preflight reports not-ok', api.ok() === false);
  check('a failed preflight writes the overlay', browser.blocker.children.length === 1);
  check('the overlay is marked as an error', browser.blocker.className === 'error');

  // A passing browser must be left alone, welcome screen intact.
  const good = fakeBrowser(DESKTOP);
  const goodApi = load(good);
  check('a passing preflight reports ok', goodApi.ok() === true);
  check('a passing preflight leaves the welcome screen', good.blocker.children.length === 0);

  // What the checks found is published for the console.
  check('the environment is published', goodApi.env() !== null && goodApi.env().webgl2 === true);

  // A late failure still reaches the screen.
  goodApi.fail('renderer-failed', new Error('no context'));
  check('a late failure writes the overlay', good.blocker.children.length === 1);
  check('a late failure stops the app', goodApi.ok() === false);

  // ...and the first report wins, because a dying renderer emits several.
  goodApi.fail('startup-failed', new Error('and another'));
  check('only the first report is shown', good.blocker.children.length === 1);

  // An unknown code must still produce a screen rather than a blank one.
  const odd = fakeBrowser(DESKTOP);
  const oddApi = load(odd);
  oddApi.fail('something-nobody-defined', new Error('?'));
  check('an unknown failure code still explains itself', odd.blocker.children.length === 1);
}

console.log(failures === 0 ? '\nall checks passed\n' : `\n${failures} check(s) FAILED\n`);
process.exit(failures === 0 ? 0 : 1);
