// Makes Sentry match tools/sentry/definition.mjs. Started by tools/hosted/run.mjs, as the
// jobs `sentry-check` (reads only) and `sentry` (makes the changes).
//
// Each piece is found by its name, compared with what we want, and made or updated only
// when it differs, so a second run changes nothing. A piece that fails doesn't stop the
// others: the first run also shows what the free plan allows. It deletes no
// dashboard, monitor or alert, and touches none that isn't in the definition. A widget added
// by hand to our dashboard goes, so make a dashboard of your own for that.
//
// The log is public. It has our own names, Sentry's status and what Sentry says is wrong
// with our definition, never the token.

const API = 'https://sentry.io';

/** Sentry takes and gives both max_values and maxValues, so keys are compared as one. */
function camelKeys(value) {
  if (Array.isArray(value)) return value.map(camelKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase()),
      camelKeys(inner),
    ]),
  );
}

/** The paths where `got` lacks something `want` has. Extra keys in `got` don't matter. */
export function differences(want, got, at = '') {
  if (want !== null && typeof want === 'object') {
    if (got === null || typeof got !== 'object') return [at || '(all)'];
    const sizes = Array.isArray(want) && want.length !== got.length ? [`${at}.length`] : [];
    return [
      ...sizes,
      ...Object.keys(want).flatMap((key) =>
        differences(want[key], got[key], at ? `${at}.${key}` : key),
      ),
    ];
  }
  // An empty value can come back as null, or not at all.
  const same = want === got || ((want ?? '') === '' && (got ?? '') === '');
  return same ? [] : [at];
}

/** Sentry gives conditions in no set order; ours are written in this one. */
const inOrder = (group) =>
  group && {
    ...group,
    conditions: [...(group.conditions ?? [])].sort((a, b) => (a.type < b.type ? -1 : 1)),
  };

/** A monitor as Sentry returns it, in the shape it takes. */
export function asSent(monitor) {
  return {
    ...monitor,
    conditionGroup: inOrder(monitor.conditionGroup),
    dataSources: (monitor.dataSources ?? []).map(({ queryObj }) => ({
      ...queryObj,
      ...queryObj?.snubaQuery,
      queryType: 1,
    })),
  };
}

/** Our widgets with the ids of the ones already there, so that they are kept. */
export function withIds(widgets, there) {
  return widgets.map((widget) => {
    const old = there.find((w) => w.title === widget.title);
    if (!old) return widget;
    const queries = widget.queries.map((q, i) =>
      old.queries?.[i]?.id ? { ...q, id: old.queries[i].id } : q,
    );
    return { ...widget, id: old.id, queries };
  });
}

/** What Sentry said about our request: only for a 4xx, short, on one line. */
export function reason(status, text) {
  if (status < 400 || status >= 500) return '';
  return ` ${text.replace(/\s+/g, ' ').slice(0, 400)}`.trimEnd();
}

export function client({ token, base = API, fetch: send = fetch }) {
  return async (method, path, body) => {
    let res;
    try {
      res = await send(`${base}/api/0/${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
        // A redirect could carry the token to another address.
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new Error(`${method}: no answer from Sentry.`);
    }
    const text = await res.text();
    if (!res.ok) {
      // Before it is cut short, so that no part of the token can be left.
      const said = reason(res.status, text.replaceAll(token, '***'));
      throw new Error(`${method}: Sentry answered ${res.status}.${said}`);
    }
    return text ? JSON.parse(text) : null;
  };
}

/**
 * Compares, and with `write` makes the changes. Returns whether every piece is as defined
 * (or, without `write`, whether Sentry answered for every piece).
 */
export async function sync({ call, definition, healthUrl, write, log = console.log }) {
  const { ORGANIZATION, PROJECT, dashboard, monitors, mailAlert } = definition;
  const org = `organizations/${ORGANIZATION}`;
  let fine = true;
  const named = (list, name) => list.find((x) => (x.title ?? x.name) === name);
  // Sentry reads a monitor's or an alert's name as a search ("dev:" is a filter to it), so
  // those lists are read whole. Dashboards search plain text, and Sentry adds many of its own.
  const lists = {
    dashboards: (name) => `?per_page=100&query=${encodeURIComponent(name)}`,
    detectors: () => '?per_page=100&project=-1',
    workflows: () => '?per_page=100&project=-1',
  };
  const find = async (kind, name) =>
    named(await call('GET', `${org}/${kind}/${lists[kind](name)}`), name);

  /**
   * One piece: look, compare, and make or change it. Returns its id, if it has one.
   * `wanted` may depend on what is there.
   */
  const piece = async (name, wanted, { kind, look, create, prepare = (w) => w }) => {
    try {
      const got = await look(name);
      const want = typeof wanted === 'function' ? wanted(got) : wanted;
      const wrong = got ? differences(camelKeys(want), camelKeys(got)) : [];
      if (got && wrong.length === 0) {
        log(`same     ${kind}: ${name}`);
        return got.id;
      }
      const what = got ? `differs in ${wrong.slice(0, 8).join(', ')}` : 'is not there';
      if (!write) {
        log(`waiting  ${kind}: ${name} (${what})`);
        return got?.id;
      }
      const path = got ? `${org}/${kind}/${got.id}/` : (create ?? `${org}/${kind}/`);
      const made = await call(got ? 'PUT' : 'POST', path, prepare(want, got));
      log(`${got ? 'changed' : 'made   '}  ${kind}: ${name} (${what})`);
      if (want.enabled && made?.enabled === false) {
        fine = false;
        log(
          `FAILED   ${kind}: ${name}. It is there, but switched off: the plan may have no place.`,
        );
      }
      return made?.id ?? got?.id;
    } catch (e) {
      fine = false;
      log(`FAILED   ${kind}: ${name}. ${e.message}`);
      return undefined;
    }
  };

  await piece(dashboard.title, dashboard, {
    kind: 'dashboards',
    look: async (name) => {
      const found = await find('dashboards', name);
      if (!found) return undefined;
      const all = await call('GET', `${org}/dashboards/${found.id}/`);
      // In our order, so that only a real difference counts.
      const ours = dashboard.widgets.map((w) => named(all.widgets, w.title));
      const extra = all.widgets.filter((w) => !named(dashboard.widgets, w.title));
      return { ...all, widgets: [...ours, ...extra], there: all.widgets };
    },
    prepare: (want, got) => (got ? { ...want, widgets: withIds(want.widgets, got.there) } : want),
  });

  const ids = [];
  for (const monitor of monitors(healthUrl)) {
    const id = await piece(monitor.name, monitor, {
      kind: 'detectors',
      look: async (name) => {
        const got = await find('detectors', name);
        return got && asSent(got);
      },
      create: `${org}/projects/${PROJECT}/detectors/`,
    });
    if (id) ids.push(String(id));
  }

  // With no monitor to hear from, the mail alert waits for the next run.
  if (ids.length > 0 || !write) {
    // After a failure above, a monitor may be missing from `ids`: keep the ones it hears now.
    const some = !fine;
    const all = (got) => [...new Set([...ids, ...(some ? (got?.detectorIds ?? []) : [])])].sort();
    await piece(mailAlert.name, (got) => ({ ...mailAlert, detectorIds: all(got) }), {
      kind: 'workflows',
      look: async (name) => {
        const got = await find('workflows', name);
        return (
          got && {
            ...got,
            triggers: inOrder(got.triggers),
            detectorIds: (got.detectorIds ?? []).map(String).sort(),
          }
        );
      },
      prepare: (want) => ({ ...want, detectorIds: want.detectorIds.map(Number) }),
    });
  }
  return fine;
}
