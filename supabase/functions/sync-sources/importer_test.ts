import { assertEquals } from '@std/assert';
import { makeLogger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { makeAdapter } from './adapter.ts';
import { handle, parse, type SyncAdapter } from './handler.ts';
import {
  type ExportRows,
  type ImportCounts,
  type ImportInput,
  MAX_ROWS,
  parseExport,
  type RowFailure,
} from './importer.ts';

const fixture = () => Deno.readTextFile(new URL('./fixtures/export.json', import.meta.url));

const input: ImportInput = {
  source_key: 'nouzot',
  export_url: 'https://example.com/nouzot/export.json',
  timeout_ms: 15000,
  max_bytes: 10_000_000,
};

type Fake = SyncAdapter & {
  imported: Array<[string, ExportRows | null, string | null]>;
  failures: RowFailure[][];
  accept?: string;
};

function fake(doc: Result<string>, reply?: Result<ImportCounts | null>): Fake {
  const f: Fake = {
    imported: [],
    failures: [],
    fetchFeed: (_url, limits) => {
      f.accept = limits.accept;
      return Promise.resolve(doc);
    },
    sync: () => Promise.resolve(err('unknown')),
    skipped: () => {},
    importSource: (key, rows, error) => {
      f.imported.push([key, rows, error]);
      if (reply) return Promise.resolve(reply);
      if (rows === null) return Promise.resolve(ok(null));
      const failed: RowFailure[] = [
        { list: 'resources', index: 2, external_id: 'res-3', reason: 'invalid' },
        { list: 'resources', index: 3, external_id: null, reason: 'invalid' },
      ];
      return Promise.resolve(ok({ resources: 2, organizations: 2, announced: false, failed }));
    },
    rowsFailed: (failures) => {
      f.failures.push(failures);
    },
  };
  return f;
}

Deno.test('a request with an export URL is an import run', () => {
  assertEquals(
    parse({ source_key: 'nouzot', export_url: 'https://example.com/nouzot/export.json' }),
    ok(input),
  );
  assertEquals(parse({ ...input, max_bytes: 999_999_999 }), ok(input), 'limits are clamped');
  assertEquals(parse({ source_key: 'nouzot', export_url: 'file:///etc/passwd' }), err('invalid'));
  assertEquals(parse({ source_key: 'Bad Key', export_url: input.export_url }), err('invalid'));
  assertEquals(parse({ source_key: 'nouzot', export_url: 7 }), err('invalid'));
});

Deno.test('the saved export parses into rows with only the known keys', async () => {
  const parsed = parseExport(await fixture());
  assertEquals(parsed.ok, true);
  if (!parsed.ok) return;
  const { resources, organizations } = parsed.value;
  assertEquals(resources.length, 4, 'every row is sent; the database judges each one');
  assertEquals(organizations.length, 2);
  assertEquals(resources[0], {
    external_id: 'res-1',
    title: 'Sample book one',
    type: 'book',
    url: 'https://example.com/r/res-1',
    description: 'A placeholder description.',
    image_url: 'https://example.com/i/res-1.jpg',
  });
  assertEquals(resources[3], {}, 'a row that is not an object is sent empty, keeping its index');
  assertEquals(organizations[0]?.contact, {
    website: 'https://example.com/o/org-1',
    email: 'info@example.com',
  });
  assertEquals(organizations[1], { external_id: 'shop-1', name: 'Sample shop', type: 'business' });
  const text = JSON.stringify(parsed.value);
  assertEquals(text.includes('never sent') || text.includes('dropped'), false);
});

Deno.test('an export that is not one is refused before anything is sent', () => {
  assertEquals(parseExport('<rss/>'), err('not_json'));
  assertEquals(parseExport('{"resources": []}'), err('not_export'));
  assertEquals(parseExport('[]'), err('not_export'));
  const many = JSON.stringify({ resources: new Array(MAX_ROWS + 1).fill({}), organizations: [] });
  assertEquals(parseExport(many), err('too_many_rows'));
  const nul = parseExport('{"resources": [{"title": "a\\u0000b"}], "organizations": []}');
  assertEquals(nul.ok && nul.value.resources[0]?.title, 'ab', 'U+0000 is dropped');
});

Deno.test('an import run sends the rows through one RPC and logs the refused rows', async () => {
  const f = fake(ok(await fixture()));
  const result = await handle(input, f);
  assertEquals(result.ok && result.value, {
    resources: 2,
    organizations: 2,
    announced: false,
    failed: [
      { list: 'resources', index: 2, external_id: 'res-3', reason: 'invalid' },
      { list: 'resources', index: 3, external_id: null, reason: 'invalid' },
    ],
  });
  assertEquals(f.accept?.startsWith('application/json'), true);
  assertEquals(f.imported.length, 1);
  assertEquals([f.imported[0]?.[0], f.imported[0]?.[2]], ['nouzot', null]);
  assertEquals(
    f.failures[0]?.map((x) => x.external_id),
    ['res-3', null],
  );
});

Deno.test('a failed fetch or a bad export is recorded and returned', async () => {
  const down = fake(err('timeout'));
  assertEquals(await handle(input, down), err('timeout'));
  assertEquals(down.imported, [['nouzot', null, 'fetch:timeout']]);
  const page = fake(ok('<html></html>'));
  assertEquals(await handle(input, page), err('not_json'));
  assertEquals(page.imported, [['nouzot', null, 'parse:not_json']]);
});

Deno.test('a failed RPC is returned', async () => {
  assertEquals(await handle(input, fake(ok(await fixture()), err('network'))), err('network'));
  assertEquals(await handle(input, fake(ok(await fixture()), ok(null))), err('unknown'));
});

Deno.test('the adapter calls api.import_source and logs refused rows by id only', async () => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const lines: string[] = [];
  const counts = { resources: 1, organizations: 0, announced: true, failed: [] };
  const a = makeAdapter({
    service: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve({ data: args?.error ? [] : [counts], error: null });
    },
    fetch: (() => Promise.resolve(new Response('{}'))) as typeof fetch,
    log: makeLogger('sync-sources', (l) => lines.push(l)),
  });
  const rows = { resources: [{ external_id: 'x' }], organizations: [] };
  assertEquals(await a.importSource('nouzot', rows, null), ok(counts));
  assertEquals(await a.importSource('nouzot', null, 'fetch:timeout'), ok(null));
  assertEquals(calls, [
    ['import_source', { source_key: 'nouzot', export: rows, error: null }],
    ['import_source', { source_key: 'nouzot', export: null, error: 'fetch:timeout' }],
  ]);
  a.rowsFailed([{ list: 'organizations', index: 4, external_id: 'org-9', reason: 'invalid' }]);
  const line = JSON.parse(lines[0] ?? '{}');
  assertEquals(
    [line.event, line.list, line.index, line.id, line.reason],
    ['row_failed', 'organizations', 4, 'org-9', 'invalid'],
  );
});
