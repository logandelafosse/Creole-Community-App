// tools/sentry: the dashboard and alerts in Sentry, made from one file. Sentry here is a
// stand-in on this machine, and no token is a real one.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const at = (file) => JSON.stringify(path.join(root, 'tools/sentry', file));

// The tools are ESM, so each case runs in a child Node process and prints JSON.
function run(code) {
  const res = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import * as sync from ${at('sync.mjs')};
       import * as definition from ${at('definition.mjs')};
       const print = (x) => process.stdout.write(JSON.stringify(x));
       ${code}`,
    ],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

const HEALTH = 'https://example.supabase.co/functions/v1/health';
const definition = run(`print({ ...definition, monitors: definition.monitors('${HEALTH}') })`);

describe('the definition', () => {
  const text = JSON.stringify(definition);

  test('uses only numbers our functions may send, as the kind and unit they send', () => {
    const list = fs.readFileSync(path.join(root, 'supabase/functions/_shared/sentry.ts'), 'utf8');
    const kinds = /^ {2}'?([a-z.]+)'?: \{\s+type: '([a-z]+)',(?:\s+unit: '([a-z]+)',)?/gm;
    const sent = [...list.matchAll(kinds)].map((m) => `${m[1]},${m[2]},${m[3] ?? '-'}`);
    const used = [...text.matchAll(/[(,]value,([^,]+,[^,]+,[^,)]+)\)/g)].map((m) => m[1]);
    expect(new Set(used).size).toBe(sent.length);
    for (const number of used) expect(sent).toContain(number);
  });

  test('has no two widgets of one name, none that overlap, and none past the edge', () => {
    const { widgets } = definition.dashboard;
    expect(new Set(widgets.map((w) => w.title)).size).toBe(widgets.length);
    const cells = widgets.flatMap(({ layout: { x, y, w, h } }) => {
      expect(x + w).toBeLessThanOrEqual(6);
      return Array.from({ length: w * h }, (_, i) => `${x + (i % w)}:${y + Math.floor(i / w)}`);
    });
    expect(new Set(cells).size).toBe(cells.length);
  });

  test('has no chart longer than the 10 lines Sentry takes', () => {
    for (const { displayType, limit = 0 } of definition.dashboard.widgets) {
      if (displayType !== 'table') expect(limit).toBeLessThanOrEqual(10);
    }
    // One that leaves some out shows the largest.
    const some = definition.dashboard.widgets.filter((w) => w.title.includes('Members: t'));
    expect(some.filter((w) => w.limit === 10)).toHaveLength(3);
    for (const { queries } of some) expect(queries[0].orderby).toBe(`-${queries[0].aggregates[0]}`);
  });

  test("asks the project's own health address once an hour", () => {
    const [uptime] = definition.monitors.filter((m) => m.type === 'uptime_domain_failure');
    expect(uptime.dataSources[0]).toMatchObject({ url: HEALTH, intervalSeconds: 3600 });
  });
});

describe('the stories', () => {
  /** The names in a list called STORIES. */
  const names = (file) => {
    const code = fs.readFileSync(path.join(root, file), 'utf8');
    const list = /export const STORIES = \[([^\]]+)\] as const/.exec(code)[1];
    return [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  };
  const app = names('apps/mobile/src/stories.ts');
  const robots = names('supabase/functions/_shared/sentry.ts');

  test('have one name each, for the robots and in the app', () => {
    expect(app).toHaveLength(12);
    expect(app).toEqual(expect.arrayContaining(robots));
  });

  test('each have a monitor for members, within the 20 the free plan allows', () => {
    const numbers = definition.monitors.filter((m) => m.type === 'metric_issue');
    expect(numbers.length).toBeLessThanOrEqual(20);
    const watched = numbers.flatMap(({ dataSources: [{ query }] }) => {
      const story = /^story:([a-z_]+) outcome:failed source:member$/.exec(query)?.[1];
      return story ? [story] : [];
    });
    expect(watched.sort()).toEqual([...app].sort());
  });

  test("never mix the robots' tries with members' own", () => {
    const { widgets } = definition.dashboard;
    const counted = widgets.filter((w) => /,story(\.time)?,/.test(JSON.stringify(w.queries)));
    expect(counted.length).toBeGreaterThan(0);
    for (const { queries } of counted) {
      expect(queries[0].conditions).toMatch(/source:(robot|member)$/);
    }
  });
});

describe('sync', () => {
  /**
   * A stand-in for Sentry that keeps what it is sent and gives it back the way Sentry does:
   * with ids, extra keys, conditions in another order, and a monitor's data source one level
   * down. Like Sentry it reads a monitor's name in a query as a search, makes monitors under
   * organizations/ only, and picks a new widget's least height itself.
   */
  const FAKE = `
    const store = { dashboards: [], detectors: [], workflows: [] };
    const calls = [];
    let refuse = () => null;
    let full = false;
    let next = 100;
    const turned = (g) => g && { ...g, conditions: [...g.conditions].reverse() };
    const give = (kind, x) => kind !== 'detectors' ? { ...x, triggers: turned(x.triggers) } : {
      ...x,
      conditionGroup: turned(x.conditionGroup),
      dataSources: x.dataSources.map((s) => ({ id: '1', queryObj: s.url
        ? { ...s, id: '2' } : { id: '2', snubaQuery: { ...s, extrapolationMode: 'unknown' } } })),
    };
    const fetch = async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      const parts = pathname.split('/').filter(Boolean);
      const kind = parts.find((p) => store[p]);
      const id = /^\\d+$/.test(parts.at(-1)) ? parts.at(-1) : null;
      calls.push([init.method, pathname, init.headers.authorization]);
      const answer = (status, body) => new Response(JSON.stringify(body), { status });
      const no = refuse(init.method, kind);
      if (no) return answer(...no);
      const makes = kind === 'detectors'
        ? 'organizations/logan-delafosse/projects/creole-community-app/detectors'
        : 'organizations/logan-delafosse/' + kind;
      if (init.method === 'POST' && pathname !== '/api/0/' + makes + '/') return answer(404, {});
      const body = init.body ? JSON.parse(init.body) : null;
      if (init.method === 'GET' && !id) {
        const q = searchParams.get('query') ?? '';
        // Without it, only the projects that the token's owner is a member of.
        if (kind !== 'dashboards' && searchParams.get('project') !== '-1') return answer(200, []);
        if (kind !== 'dashboards' && /\\w:(\\s|$)/.test(q)) return answer(400, { detail: 'Empty string' });
        return answer(200, store[kind].filter((x) => (x.title ?? x.name).includes(q))
          .map((x) => give(kind, kind === 'dashboards' ? { id: x.id, title: x.title } : x)));
      }
      const old = store[kind].find((x) => x.id === id);
      if (init.method === 'GET') return answer(200, give(kind, old));
      const kept = { ...old, ...body, id: id ?? String(next++), createdBy: 'someone' };
      if (full && body.type === 'uptime_domain_failure') kept.enabled = false;
      if (kept.widgets) {
        kept.widgets = kept.widgets.map((w) => ({ id: String(next++), ...w,
          layout: w.id || !w.layout ? w.layout
            : { ...w.layout, minH: w.displayType === 'big_number' ? 1 : 2 },
          queries: w.queries.map((q) => ({ id: String(next++), isHidden: false, ...q })) }));
      }
      store[kind] = [...store[kind].filter((x) => x !== old), kept];
      return answer(old ? 200 : 201, give(kind, kept));
    };
    const go = async (write) => {
      const lines = [];
      const fine = await sync.sync({
        call: sync.client({ token: 'sntryu_test', base: 'https://sentry.test', fetch }),
        definition, healthUrl: '${HEALTH}', write, log: (l) => lines.push(l),
      });
      const writes = calls.splice(0).filter(([m]) => m !== 'GET');
      return { fine, lines, writes };
    };
  `;

  test('makes each piece once; a second run changes nothing', () => {
    const { first, second, alert, detectors } = run(`${FAKE}
      const first = await go(true);
      const second = await go(true);
      print({ first, second, alert: store.workflows[0], detectors: store.detectors.map((d) => d.id) });`);
    expect(first.fine).toBe(true);
    expect(first.writes.map(([method, where]) => [method, where])).toEqual([
      ['POST', '/api/0/organizations/logan-delafosse/dashboards/'],
      ...definition.monitors.map(() => [
        'POST',
        '/api/0/organizations/logan-delafosse/projects/creole-community-app/detectors/',
      ]),
      ['POST', '/api/0/organizations/logan-delafosse/workflows/'],
    ]);
    expect(alert.detectorIds.map(String).sort()).toEqual([...detectors].sort());
    expect(second.fine).toBe(true);
    expect(second.writes).toEqual([]);
    expect(second.lines.every((l) => l.startsWith('same'))).toBe(true);
  });

  test('puts back what someone changed by hand, and keeps the ids of the widgets', () => {
    const { before, after, back } = run(`${FAKE}
      await go(true);
      const ids = () => store.dashboards[0].widgets.map((w) => w.id);
      const before = ids();
      store.dashboards[0].widgets[0].thresholds.max_values.max2 = 50;
      store.dashboards[0].widgets.push({ id: '9', title: 'Mine', queries: [] });
      const back = await go(true);
      print({ before, after: ids(), back });`);
    expect(back.writes.map(([method]) => method)).toEqual(['PUT']);
    expect(back.lines[0]).toMatch(/changed .*widgets\.0\.thresholds\.maxValues\.max2/);
    expect(after).toEqual(before);
  });

  test('sentry-check writes nothing and says what is waiting', () => {
    const { check } = run(`${FAKE} print({ check: await go(false) });`);
    expect(check.fine).toBe(true);
    expect(check.writes).toEqual([]);
    // The dashboard, the monitors and the mail alert.
    expect(check.lines).toHaveLength(definition.monitors.length + 2);
    expect(check.lines.every((l) => /^waiting .*is not there/.test(l))).toBe(true);
  });

  test("one refusal doesn't stop the rest, and the log has the reason and no token", () => {
    const { out } = run(`${FAKE}
      refuse = (method, kind) => method === 'POST' && kind === 'dashboards'
        ? [403, { detail: 'Not on your plan. sntryu_test' }] : null;
      print({ out: await go(true) });`);
    expect(out.fine).toBe(false);
    expect(out.lines[0]).toMatch(/^FAILED .*answered 403\. .*Not on your plan/);
    expect(out.lines.slice(1).every((l) => l.startsWith('made'))).toBe(true);
    expect(out.lines.join()).not.toMatch(/sntryu/);
  });

  test('a monitor Sentry did not answer for keeps its place in the mail alert', () => {
    const { before, after, off } = run(`${FAKE}
      await go(true);
      const before = store.workflows[0].detectorIds.map(String).sort();
      let first = true;
      refuse = (method, kind) => {
        if (kind !== 'detectors' || !first) return null;
        first = false;
        return [503, {}];
      };
      await go(true);
      const after = store.workflows[0].detectorIds.map(String).sort();
      refuse = () => null;
      store.detectors[0].enabled = false;
      print({ before, after, off: await go(false) });`);
    expect(before).toHaveLength(definition.monitors.length);
    expect(after).toEqual(before);
    expect(off.lines.filter((l) => /^waiting .*differs in enabled/.test(l))).toHaveLength(1);
  });

  test('a monitor that Sentry makes switched off fails the job', () => {
    const { out } = run(`${FAKE} full = true; print({ out: await go(true) });`);
    expect(out.fine).toBe(false);
    expect(out.lines.filter((l) => /^FAILED .*does not answer.*switched off/.test(l))).toHaveLength(
      1,
    );
    expect(out.lines.at(-1)).toMatch(/^made/);
  });

  test('a token is hidden before the text is cut short', () => {
    const { said } = run(`
      const call = sync.client({ token: 'sntryu_test', fetch: async () =>
        new Response('x'.repeat(395) + 'sntryu_test', { status: 400 }) });
      print({ said: await call('GET', 'x').catch((e) => e.message) });`);
    expect(said).toMatch(/answered 400/);
    expect(said).not.toMatch(/sntr/);
  });

  test("a server error's own text stays out of the log, and a redirect is not followed", () => {
    const { lines, redirect } = run(`${FAKE}
      refuse = () => [500, { detail: 'inside' }];
      const { lines } = await go(false);
      let redirect;
      await sync.client({ token: 't', fetch: async (_, init) => {
        redirect = init.redirect;
        return new Response('{}');
      } })('GET', 'x');
      print({ lines, redirect });`);
    expect(lines.join()).not.toMatch(/inside/);
    expect(lines[0]).toMatch(/answered 500\.$/);
    expect(redirect).toBe('error');
  });
});

test('the jobs run on dev only', () => {
  const res = spawnSync(
    process.execPath,
    [path.join(root, 'tools/hosted/run.mjs'), 'sentry', 'live'],
    { encoding: 'utf8', env: { PATH: process.env.PATH, SENTRY_SETUP_TOKEN: 'sntryu_test' } },
  );
  expect(res.status).toBe(1);
  expect(res.stderr.trim()).toBe('Run sentry on dev: one Sentry shows every project.');
});
