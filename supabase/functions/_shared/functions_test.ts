import { assertEquals } from '@std/assert';
import { functionProblems, type FunctionFacts } from './inventory.ts';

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
