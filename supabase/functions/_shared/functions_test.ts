import { assertEquals } from '@std/assert';
import { checkCaller, type CallerDeps, type CallerKind } from './caller.ts';
import { functionProblems, type FunctionFacts } from './inventory.ts';
import { err, ok } from './result.ts';

const root = new URL('../', import.meta.url);

async function functionDirs(): Promise<string[]> {
  const dirs: string[] = [];
  for await (const entry of Deno.readDir(root)) {
    if (entry.isDirectory && !entry.name.startsWith('_') && !entry.name.startsWith('.')) {
      dirs.push(entry.name);
    }
  }
  return dirs.sort();
}

async function facts(name: string): Promise<FunctionFacts> {
  const dir = new URL(`${name}/`, root);
  const files: string[] = [];
  for await (const entry of Deno.readDir(dir)) if (entry.isFile) files.push(entry.name);
  const read = (file: string) =>
    files.includes(file) ? Deno.readTextFile(new URL(file, dir)) : Promise.resolve('');
  const handler = files.includes('handler.ts')
    ? ((await import(new URL('handler.ts', dir).href)) as Record<string, unknown>)
    : {};
  return {
    name,
    files,
    handler,
    handlerSource: await read('handler.ts'),
    indexSource: await read('index.ts'),
  };
}

Deno.test('every function has a caller check, a pure handler, and an adapter', async () => {
  const dirs = await functionDirs();
  const problems: string[] = [];
  for (const name of dirs) problems.push(...functionProblems(await facts(name)));
  assertEquals(problems, []);
});

// Functions that take a visitor (a caller with no valid member token). Adding one
// here is a deliberate, reviewed step. `health` answers with codes only, for an
// outside check that has no key.
const VISITOR_FUNCTIONS: readonly string[] = ['health', 'send-feedback'];

// Auth accepts no token as a member here: the anon (publishable) key, an expired
// JWT and junk all come back null, as they do from Supabase Auth.
const noMembers: CallerDeps = {
  cronSecret: ['cron', 'test', 'value'].join('-'),
  serviceKey: ['service', 'test', 'value'].join('-'),
  verifyMember: () => Promise.resolve(null),
};
const ANON_KEY = ['anon', 'key'].join('-');

Deno.test(
  'only the listed functions take a visitor; the rest refuse no token or the anon key',
  async () => {
    const problems: string[] = [];
    for (const name of await functionDirs()) {
      const callers = ((await facts(name)).handler.spec as { callers: readonly CallerKind[] })
        .callers;
      const listed = VISITOR_FUNCTIONS.includes(name);
      if (callers.includes('visitor') !== listed) {
        problems.push(`${name}: lists visitor ${callers.includes('visitor')}, expected ${listed}`);
      }
      const want = listed ? ok({ kind: 'visitor' }) : err('unauthenticated');
      for (const [label, h] of [
        ['no token', new Headers()],
        ['anon key', new Headers({ authorization: `Bearer ${ANON_KEY}` })],
        ['expired token', new Headers({ authorization: 'Bearer expired' })],
      ] as const) {
        const got = await checkCaller(h, callers, noMembers);
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          problems.push(`${name}: ${label} gave ${JSON.stringify(got)}`);
        }
      }
    }
    assertEquals(problems, []);
  },
);

// Functions that answer a browser on an origin in KV_WEB_ORIGINS (`_shared/cors.ts`):
// the ones the web app calls. The app calls `apple-token` on iOS only.
const WEB_FUNCTIONS: readonly string[] = ['send-feedback', 'unfurl-link'];

Deno.test(
  'only the listed functions answer browsers, and none that takes cron or service',
  async () => {
    const web: string[] = [];
    for (const name of await functionDirs()) {
      const spec = (await facts(name)).handler.spec as {
        callers: readonly CallerKind[];
        web?: boolean;
      };
      if (!spec.web) continue;
      web.push(name);
      assertEquals(
        spec.callers.filter((c) => c === 'cron' || c === 'service'),
        [],
        name,
      );
    }
    assertEquals(web, WEB_FUNCTIONS);
  },
);

const good: FunctionFacts = {
  name: 'sample',
  files: ['index.ts', 'handler.ts', 'adapter.ts'],
  handler: { spec: { name: 'sample', callers: ['cron'] } },
  handlerSource: "import type { Result } from '../_shared/result.ts';",
  indexSource: 'serve(spec, makeDeps);',
};

Deno.test('a well-formed function passes', () => {
  assertEquals(functionProblems(good), []);
});

Deno.test('visitor is a known caller kind', () => {
  const open = { ...good, handler: { spec: { name: 'sample', callers: ['member', 'visitor'] } } };
  assertEquals(functionProblems(open), []);
});

Deno.test('a function without a caller check fails', () => {
  const noCallers = { ...good, handler: { spec: { name: 'sample', callers: [] } } };
  assertEquals(functionProblems(noCallers), ['sample: no caller check (spec.callers is empty)']);
});

Deno.test('a function that skips serve() fails', () => {
  const raw = { ...good, indexSource: 'Deno.serve(() => new Response("hi"));' };
  assertEquals(functionProblems(raw), [
    'sample: index.ts must call serve(spec, ...) from _shared/serve.ts',
  ]);
});

Deno.test('a handler with outside calls fails', () => {
  const impure = { ...good, handlerSource: "const key = Deno.env.get('X');" };
  assertEquals(functionProblems(impure), [
    'sample: handler.ts makes outside calls; move them to adapter.ts',
  ]);
});

Deno.test('missing files and unknown caller kinds are named', () => {
  const bad = {
    ...good,
    files: ['index.ts'],
    handler: { spec: { name: 'other', callers: ['anyone'] } },
  };
  assertEquals(functionProblems(bad), [
    'sample: missing handler.ts',
    'sample: missing adapter.ts',
    'sample: spec.name is not the directory name',
    'sample: unknown caller kind anyone',
  ]);
});
