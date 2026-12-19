// The device flows in .maestro/ (K101) can't run here (no emulator), so this
// checks what can be checked without one: each file parses, uses only known
// Maestro commands, names its steps, takes screenshots under names no other
// flow uses, and taps only testIDs that exist in the app. The smoke workflow
// runs them on an Android emulator.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// js-yaml comes with ESLint's config loader (package-lock: node_modules/js-yaml).
const yaml = require('js-yaml');

const {
  failedSteps,
  failureScreenshots,
  issueBody,
  parseJunit,
  report,
} = require('../smoke/report');

const root = path.join(__dirname, '..', '..');
const flowsDir = path.join(root, '.maestro');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const KNOWN = new Set([
  'launchApp',
  'tapOn',
  'inputText',
  'eraseText',
  'hideKeyboard',
  'extendedWaitUntil',
  'assertVisible',
  'assertNotVisible',
  'scrollUntilVisible',
  'scroll',
  'takeScreenshot',
  'runFlow',
  'back',
  'waitForAnimationToEnd',
]);
const JOURNEYS = [
  'post-and-comment',
  'group-join-and-post',
  'direct-message',
  'report-and-block',
  'event-rsvp',
  'account-deletion',
];

/** A flow file: its header (appId) and its commands. */
function load(file) {
  const docs = yaml.loadAll(fs.readFileSync(path.join(flowsDir, file), 'utf8'));
  expect(docs).toHaveLength(2);
  const [header, commands] = docs;
  return { header, commands };
}

const entries = (commands) =>
  commands.map((c) => (typeof c === 'string' ? [c, null] : Object.entries(c)[0]));

const topLevel = fs
  .readdirSync(flowsDir)
  .filter((f) => f.endsWith('.yaml') && f !== 'config.yaml')
  .sort();
const common = fs.readdirSync(path.join(flowsDir, 'common')).map((f) => `common/${f}`);

/** Every command of a flow with sub-flows expanded and their ${VARS} filled in. */
function expand(file, env = {}) {
  const fill = (v) =>
    typeof v === 'string'
      ? v.replace(/\$\{(\w+)\}/g, (_, name) => {
          if (!(name in env)) throw new Error(`${file} uses \${${name}} with no value`);
          return env[name];
        })
      : v;
  return entries(load(file).commands).flatMap(([kind, body]) => {
    if (kind === 'runFlow') {
      const target = typeof body === 'string' ? body : body.file;
      return expand(target, { ...env, ...(body.env ?? {}) });
    }
    const filled =
      body && typeof body === 'object'
        ? JSON.parse(JSON.stringify(body), (_, v) => fill(v))
        : fill(body);
    return [[kind, filled, file]];
  });
}

/** Every testID in the app and packages, literal or a template as a pattern. */
function testIds() {
  const ids = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '__tests__', 'android', 'ios', 'dist'].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(e.name)) {
        const text = fs.readFileSync(full, 'utf8');
        for (const [, a, b, c] of text.matchAll(
          /[tT]estID(?:=|:\s*)(?:"([^"]+)"|'([^']+)'|\{?`([^`]+)`\}?)/g,
        )) {
          const raw = a ?? b ?? c;
          const pattern = raw
            .split(/\$\{[^}]+\}/)
            .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('.+');
          ids.push(new RegExp(`^${pattern}$`));
        }
      }
    }
  };
  walk(path.join(root, 'apps', 'mobile'));
  walk(path.join(root, 'packages'));
  return ids;
}

describe('.maestro device flows', () => {
  test('there is one flow per core journey, beside the gate flow', () => {
    expect(topLevel).toEqual([...JOURNEYS.map((j) => `${j}.yaml`), 'gate.yaml'].sort());
  });

  test.each([...topLevel, ...common])('%s parses and uses only known commands', (file) => {
    const { header, commands } = load(file);
    expect(header).toEqual({ appId: 'org.creolecommunity.app.dev' });
    for (const [kind] of entries(commands)) expect(KNOWN).toContain(kind);
  });

  test.each(topLevel)('%s starts from a fresh sign-up and takes screenshots', (file) => {
    const [first] = entries(load(file).commands);
    expect(first).toEqual(['runFlow', { file: 'common/sign-up.yaml', env: expect.any(Object) }]);
    const shots = expand(file).filter(([kind]) => kind === 'takeScreenshot');
    expect(shots.length).toBeGreaterThanOrEqual(10);
  });

  test.each(topLevel)('%s names each wait, so a failure names its step', (file) => {
    for (const [kind, body, from] of expand(file)) {
      if (kind === 'extendedWaitUntil') {
        expect({ from, label: typeof body.label }).toEqual({ from, label: 'string' });
      }
    }
  });

  test('screenshot names are unique across the flows that share one folder', () => {
    const names = topLevel.flatMap((file) =>
      expand(file)
        .filter(([kind]) => kind === 'takeScreenshot')
        .map(([, body]) => (typeof body === 'string' ? body : body.path)),
    );
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    for (const n of names) expect(n).toMatch(/^[a-z0-9-]+$/);
  });

  test('every id a flow taps or waits for is a testID in the app', () => {
    const ids = testIds();
    const used = new Set();
    const collect = (v) => {
      if (Array.isArray(v)) v.forEach(collect);
      else if (v && typeof v === 'object') {
        for (const [k, inner] of Object.entries(v)) {
          if (k === 'id' && typeof inner === 'string') used.add(inner);
          else collect(inner);
        }
      }
    };
    for (const file of topLevel) for (const [, body] of expand(file)) collect(body);
    expect(used.size).toBeGreaterThan(20);
    const missing = [...used].filter((id) => !ids.some((re) => re.test(id)));
    expect(missing).toEqual([]);
  });
});

describe('smoke workflow', () => {
  const smoke = read('.github/workflows/smoke.yml');

  test('runs every flow in .maestro and keeps the screenshots on every run', () => {
    expect(smoke).toMatch(/maestro test \.\.\/\.maestro\b(?!\/)/);
    expect(smoke).toMatch(/upload-artifact[\s\S]*?if: always\(\)/);
  });

  test('a failed scheduled night opens or updates a bug issue', () => {
    expect(smoke).toMatch(/issues: write/);
    expect(smoke).toMatch(/if: failure\(\) && github\.event_name == 'schedule'/);
    expect(smoke).toContain('node tools/smoke/report.js smoke-output');
    expect(smoke).toContain('labels[]=bug');
  });

  test('docs/testing.md walks each journey on iOS by hand', () => {
    const doc = read('docs/testing.md');
    for (const journey of JOURNEYS) expect(doc).toContain(`\`.maestro/${journey}.yaml\``);
  });
});

describe('tools/smoke/report.js', () => {
  const junit = `<?xml version="1.0"?>
<testsuites>
  <testsuite name="Test Suite" tests="3" failures="2">
    <testcase id="gate" name="gate" classname="gate" time="40.1"/>
    <testcase id="event-rsvp" name="event-rsvp" classname="event-rsvp" time="30">
      <failure>Element not found: Id matching regex: event-going &amp; more</failure>
    </testcase>
    <testcase id="direct-message" name="direct-message" time="50">
      <error message="Assertion is false: &quot;x&quot; is visible"/>
    </testcase>
  </testsuite>
</testsuites>`;

  test('reads the failed flows and their messages from the JUnit report', () => {
    expect(parseJunit(junit)).toEqual([
      { flow: 'event-rsvp', message: 'Element not found: Id matching regex: event-going & more' },
      { flow: 'direct-message', message: 'Assertion is false: "x" is visible' },
    ]);
  });

  test('names the failed step from the command log and lists failure screenshots', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-'));
    fs.writeFileSync(path.join(dir, 'report.xml'), junit);
    fs.mkdirSync(path.join(dir, '2026-12-19_080000'));
    fs.writeFileSync(
      path.join(dir, '2026-12-19_080000', 'commands-(event-rsvp).json'),
      JSON.stringify([
        {
          command: { tapOnElement: { selector: { idRegex: 'home-events' } } },
          metadata: { status: 'COMPLETED' },
        },
        {
          command: { extendedWaitUntilCommand: { label: "The event opens with I'm going" } },
          metadata: { status: 'FAILED' },
        },
      ]),
    );
    fs.writeFileSync(path.join(dir, '2026-12-19_080000', 'screenshot-❌-1-(event-rsvp).png'), '');
    fs.writeFileSync(path.join(dir, 'event-rsvp-01-events.png'), '');

    expect(failedSteps(dir)).toEqual({ 'event-rsvp': "The event opens with I'm going" });
    expect(failureScreenshots(dir)).toEqual([
      path.join('2026-12-19_080000', 'screenshot-❌-1-(event-rsvp).png'),
    ]);
    const body = report(dir, 'https://example.com/run/1');
    expect(body).toContain("| event-rsvp | The event opens with I'm going | Element not found");
    expect(body).toContain('| direct-message | see the run log | Assertion is false');
    expect(body).toContain('screenshot-❌-1-(event-rsvp).png');
    expect(body).toContain('Run: https://example.com/run/1');
  });

  test('says so when no report was written', () => {
    const body = issueBody({
      failures: [],
      steps: {},
      screenshots: [],
      runUrl: 'u',
      reportFound: false,
    });
    expect(body).toContain('No flow report was written');
    expect(report(path.join(os.tmpdir(), 'no-such-smoke-dir'), 'u')).toContain(
      'No flow report was written',
    );
  });
});
