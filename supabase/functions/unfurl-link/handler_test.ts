import { assertEquals } from '@std/assert';
import type { RpcCall } from '../_shared/db.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { makeAdapter } from './adapter.ts';
import {
  extractPreview,
  handle,
  isPublicIp,
  normalizeUrl,
  parse,
  type Preview,
  spec,
  type Ticket,
  type UnfurlAdapter,
} from './handler.ts';

const LIMITS = { timeoutMs: 50, maxBytes: 2000, maxRedirects: 2 };
const PAGE = `<html><head><title>Fallback</title>
<meta property="og:title" content="Gumbo &amp; <b>Friends</b>">
<meta content="/img/g.jpg" property='og:image'>
<meta property="og:site_name" content="Example Kitchen"></head><body>hi</body></html>`;

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });
const never = <T>() => new Promise<T>(() => {});

interface Fake extends UnfurlAdapter {
  fetched: string[];
  saved: Array<[string, Preview]>;
}

function fake(opts: {
  ticket?: Result<Ticket>;
  dns?: Record<string, string[]>;
  pages?: Record<string, () => Promise<Response>>;
}): Fake {
  const f: Fake = {
    fetched: [],
    saved: [],
    begin: () => Promise.resolve(opts.ticket ?? ok({ cached: null, limits: LIMITS })),
    resolve: (host) => {
      const ips = (opts.dns ?? { 'example.com': ['93.184.216.34'] })[host];
      return Promise.resolve(ips ? ok(ips) : err('unreachable'));
    },
    fetchPage: (url) => {
      f.fetched.push(url);
      const page = opts.pages?.[url];
      return page ? page() : Promise.resolve(html(PAGE));
    },
    save: (url, preview) => {
      f.saved.push([url, preview]);
      return Promise.resolve(ok(preview));
    },
  };
  return f;
}

const run = (url: string, f: Fake) => handle({ url }, f);

Deno.test('members call it with one link', () => {
  assertEquals([spec.name, spec.callers], ['unfurl-link', ['member']]);
  assertEquals(parse({ url: 'https://example.com' }), ok({ url: 'https://example.com' }));
  assertEquals(parse({}), err('invalid'));
  assertEquals(parse({ url: 'x'.repeat(2049) }), err('invalid'));
});

Deno.test('only http(s) links on default ports, without credentials', () => {
  assertEquals(normalizeUrl('https://Example.com/a#top'), ok('https://example.com/a'));
  assertEquals(normalizeUrl('http://example.com:80/a'), ok('http://example.com/a'));
  for (const bad of [
    'ftp://example.com/',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'http://example.com:8080/',
    'https://user:pw@example.com/',
    'not a link',
  ]) {
    assertEquals(normalizeUrl(bad), err('invalid_url'), bad);
  }
});

Deno.test('private, local and metadata addresses are not public', () => {
  const blocked =
    '127.0.0.1 10.1.2.3 172.16.5.4 192.168.1.1 169.254.169.254 100.64.0.1 100.100.100.200 ' +
    '0.0.0.0 224.0.0.1 255.255.255.255 ::1 :: fe80::1 fc00::1 fd00:ec2::254 ::ffff:127.0.0.1 ' +
    '::ffff:7f00:1 64:ff9b::a9fe:a9fe 2002:c0a8:101::1 2001:db8::1 ff02::1 fe80::1%eth0 nonsense';
  for (const ip of blocked.split(' ')) {
    assertEquals(isPublicIp(ip), false, ip);
  }
  for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8']) {
    assertEquals(isPublicIp(ip), true, ip);
  }
});

Deno.test('a link to a private address is refused before any fetch', async () => {
  const f = fake({
    dns: { 'intranet.example': ['10.0.0.5'], 'mixed.example': ['8.8.8.8', '::1'] },
  });
  for (const url of [
    'http://intranet.example/',
    'http://mixed.example/',
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://0x7f000001/',
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost/',
    'http://printer.local/',
    'http://intranet/',
  ]) {
    assertEquals(await run(url, f), err('blocked_address'), url);
  }
  assertEquals([f.fetched, f.saved], [[], []]);
});

Deno.test('redirects are followed a few times and checked at every hop', async () => {
  const f = fake({
    pages: {
      'https://example.com/a': () => Promise.resolve(redirect('/b')),
      'https://example.com/b': () => Promise.resolve(redirect('http://169.254.169.254/x')),
      'https://example.com/loop': () => Promise.resolve(redirect('/loop')),
      'https://example.com/port': () => Promise.resolve(redirect('http://example.com:2375/')),
    },
  });
  assertEquals(await run('https://example.com/a', f), err('blocked_address'));
  assertEquals(f.fetched, ['https://example.com/a', 'https://example.com/b']);
  assertEquals(await run('https://example.com/loop', f), err('too_many_redirects'));
  assertEquals(await run('https://example.com/port', f), err('invalid_url'));
  assertEquals(f.saved, []);
});

Deno.test(
  'a redirect with no Location, or to a non-web or local link, gives no preview',
  async () => {
    const f = fake({
      pages: {
        'https://example.com/bare': () => Promise.resolve(new Response(null, { status: 302 })),
        'https://example.com/js': () => Promise.resolve(redirect('javascript:alert(1)')),
        'https://example.com/file': () => Promise.resolve(redirect('file:///etc/passwd')),
        'https://example.com/v6': () => Promise.resolve(redirect('//[::1]/admin')),
      },
    });
    assertEquals(await run('https://example.com/bare', f), err('unreachable'));
    assertEquals(await run('https://example.com/js', f), err('invalid_url'));
    assertEquals(await run('https://example.com/file', f), err('invalid_url'));
    assertEquals(await run('https://example.com/v6', f), err('blocked_address'));
    assertEquals(f.fetched.includes('http://[::1]/admin'), false);
    assertEquals(f.saved, []);
  },
);

Deno.test('a lookup cut off by the deadline is a timeout', async () => {
  const f = fake({});
  f.resolve = () => never();
  assertEquals(await run('https://example.com/a', f), err('timeout'));
  assertEquals([f.fetched, f.saved], [[], []]);
});

Deno.test('a slow page times out and nothing is stored', async () => {
  const stalled = new ReadableStream<Uint8Array>({ pull: () => never() });
  const f = fake({
    pages: {
      'https://example.com/slow': () => never(),
      'https://example.com/drip': () =>
        Promise.resolve(new Response(stalled, { headers: { 'content-type': 'text/html' } })),
    },
  });
  assertEquals(await run('https://example.com/slow', f), err('timeout'));
  assertEquals(await run('https://example.com/drip', f), err('timeout'));
  assertEquals(f.saved, []);
});

Deno.test('a huge page, an error, another type or a failed fetch gives no preview', async () => {
  const sized = (n: number) => html('x'.repeat(n), n > 0 ? {} : { 'content-length': '9999' });
  const pages: Record<string, [() => Promise<Response>, string]> = {
    said: [() => Promise.resolve(sized(0)), 'too_large'],
    sent: [() => Promise.resolve(sized(LIMITS.maxBytes + 1)), 'too_large'],
    // The header says the page is small; the body says otherwise.
    lied: [
      () => Promise.resolve(html('x'.repeat(LIMITS.maxBytes + 1), { 'content-length': '10' })),
      'too_large',
    ],
    '404': [() => Promise.resolve(new Response('no', { status: 404 })), 'unreachable'],
    pdf: [
      () => Promise.resolve(new Response('%PDF', { headers: { 'content-type': 'x/pdf' } })),
      'not_html',
    ],
    down: [() => Promise.reject(new TypeError('connection refused')), 'unreachable'],
  };
  const f = fake({
    pages: Object.fromEntries(
      Object.entries(pages).map(([path, [page]]) => [`https://example.com/${path}`, page]),
    ),
  });
  for (const [path, [, code]] of Object.entries(pages)) {
    assertEquals(await run(`https://example.com/${path}`, f), err(code), path);
  }
  assertEquals(await run('https://nowhere.example/', f), err('unreachable'));
  assertEquals(f.saved, []);
});

Deno.test('a page is read, stored by its link, and returned', async () => {
  const f = fake({});
  const preview: Preview = {
    title: 'Gumbo & Friends',
    imageUrl: 'https://example.com/img/g.jpg',
    siteName: 'Example Kitchen',
  };
  assertEquals(
    await run('https://Example.com:443/post#c', f),
    ok({ preview, cached: false, url: 'https://example.com/post#c' }),
  );
  assertEquals(f.saved, [['https://example.com/post', preview]]);
});

Deno.test('a cached preview is returned without fetching', async () => {
  const cached: Preview = { title: 'Cached', imageUrl: null, siteName: 'Example' };
  const f = fake({ ticket: ok({ cached, limits: LIMITS }) });
  assertEquals(
    await run('https://example.com', f),
    ok({ preview: cached, cached: true, url: 'https://example.com/' }),
  );
  assertEquals([f.fetched, f.saved], [[], []]);
});

Deno.test('a refusal from the gate stops the unfurl', async () => {
  const f = fake({ ticket: err('rate_limited') });
  assertEquals(await run('https://example.com/a', f), err('rate_limited'));
  assertEquals(f.fetched, []);
});

Deno.test('page text becomes short plain strings', () => {
  assertEquals(
    extractPreview(
      `<title> A &lt;i&gt;long&lt;/i&gt;\n title ${'t'.repeat(400)}</title>
       <meta name="twitter:image" content="javascript:alert(1)">`,
      'https://www.example.org/x',
    ),
    {
      title: `A long title ${'t'.repeat(400)}`.slice(0, 300),
      imageUrl: null,
      siteName: 'example.org',
    },
  );
  assertEquals(
    extractPreview(
      '<meta property="og:image" content="http://10.0.0.1/a.png">',
      'https://a.example/',
    ),
    { title: null, imageUrl: null, siteName: 'a.example' },
  );
});

Deno.test('an image must be an https link on a public host', () => {
  const image = (src: string) =>
    extractPreview(`<meta property="og:image" content="${src}">`, 'https://a.example/').imageUrl;
  for (const bad of [
    'https://localhost/a.png',
    'https://cdn.localhost/a.png',
    'https://printer.local/a.png',
    'https://metadata.google.internal/a.png',
    'https://127.0.0.1/a.png',
    'https://[::1]/a.png',
    'https://user:pw@example.com/a.png',
    'http://example.com/a.png',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
  ]) {
    assertEquals(image(bad), null, bad);
  }
  assertEquals(image('https://cdn.example.com/a.png'), 'https://cdn.example.com/a.png');
  assertEquals(image('/a.png'), 'https://a.example/a.png');
  assertEquals(image('https://8.8.8.8/a.png'), 'https://8.8.8.8/a.png');
});

Deno.test('only the head, or the first 64 KB, is read', () => {
  const late = `<html><head><title>Early</title>${' '.repeat(70_000)}<meta property="og:title" content="Late"></head>`;
  assertEquals(extractPreview(late, 'https://a.example/').title, 'Early');
  const body = '<head><title>Head</title></head><body><meta property="og:title" content="Body">';
  assertEquals(extractPreview(body, 'https://a.example/').title, 'Head');
  // An unclosed tag ends the reading; what came before it still counts.
  const cut = '<meta property="og:title" content="First"><meta name="x" content="never closed';
  assertEquals(extractPreview(cut, 'https://a.example/').title, 'First');
  assertEquals(extractPreview('<title>No end', 'https://a.example/').title, null);
});

Deno.test('a page full of unclosed tags is read in well under a second', () => {
  const size = 1_048_576;
  const fill = (unit: string) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
  for (const page of [
    fill('<meta '),
    fill('<title>'),
    fill('<meta content="x" <title '),
    fill("<meta a='"),
    `<meta ${fill('a')}>`,
    `<title>${fill('<')}</title>`,
    `<title>${fill('&a')}</title>`,
  ]) {
    const started = performance.now();
    extractPreview(page, 'https://a.example/');
    const took = performance.now() - started;
    assertEquals(took < 250, true, `${page.slice(0, 20)}: ${Math.round(took)} ms`);
  }
});

Deno.test('the adapter asks as the member, stores as the server, and reads DNS', async () => {
  const calls: Array<[string, string, Record<string, unknown> | undefined]> = [];
  const rpc =
    (who: string, data: unknown): RpcCall =>
    (fn, args) => {
      calls.push([who, fn, args]);
      return Promise.resolve({ data, error: null });
    };
  const row = { title: 'T', image_url: null, site_name: 'S' };
  const p: Preview = { title: 'T', imageUrl: null, siteName: 'S' };
  let sent: RequestInit | undefined;
  const a = makeAdapter({
    member: rpc('member', [
      { cached: true, ...row, timeout_ms: 9, max_bytes: 8, max_redirects: 1 },
    ]),
    service: rpc('service', [row]),
    resolveDns: (host, type) =>
      type === 'A' ? Promise.resolve([`8.8.8.${host.length}`]) : Promise.reject(notFound()),
    fetch: (_input, init) => {
      sent = init;
      return Promise.resolve(html(''));
    },
  });
  const signal = new AbortController().signal;
  const limits = { timeoutMs: 9, maxBytes: 8, maxRedirects: 1 };
  assertEquals(await a.begin('https://example.com/'), ok({ cached: p, limits }));
  assertEquals(await a.resolve('abc', signal), ok(['8.8.8.3']));
  await a.fetchPage('https://example.com/', signal);
  assertEquals(sent?.redirect, 'manual');
  assertEquals(await a.save('https://example.com/', p), ok(p));
  const saved = { url: 'https://example.com/', page_title: 'T', page_image_url: null };
  assertEquals(calls, [
    ['member', 'request_link_preview', { url: 'https://example.com/' }],
    ['service', 'save_link_preview', { ...saved, page_site_name: 'S' }],
  ]);
});

const notFound = () => Object.assign(new Error('no records'), { name: 'NotFound' });

Deno.test('a failed DNS lookup refuses; only "no records" counts as empty', async () => {
  const resolver = (a: () => Promise<string[]>, aaaa: () => Promise<string[]>) =>
    makeAdapter({
      member: () => Promise.resolve({ data: null, error: null }),
      service: () => Promise.resolve({ data: null, error: null }),
      resolveDns: (_host, type) => (type === 'A' ? a() : aaaa()),
      fetch: () => Promise.resolve(html('')),
    });
  const live = new AbortController().signal;
  const ip = () => Promise.resolve(['8.8.8.8']);
  const none = () => Promise.reject(notFound());
  const broken = () => Promise.reject(new Error('server failure'));
  assertEquals(await resolver(ip, none).resolve('a.example', live), ok(['8.8.8.8']));
  assertEquals(await resolver(none, none).resolve('a.example', live), ok([]));
  assertEquals(await resolver(ip, broken).resolve('a.example', live), err('unreachable'));
  assertEquals(await resolver(broken, ip).resolve('a.example', live), err('unreachable'));

  const late = new AbortController();
  const cut = () => {
    late.abort();
    return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  };
  assertEquals(await resolver(ip, cut).resolve('a.example', late.signal), err('timeout'));
});
