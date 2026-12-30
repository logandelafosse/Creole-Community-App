// The "Added for you" rows must be what the send-feedback function puts under
// "Added by the app" for the same request. These tests run the function's own
// parse() and issueBody() (supabase/functions/send-feedback/handler.ts) on the
// body sendFeedback sends, and compare.
import path from 'node:path';

import {
  buildReview,
  feedbackRequest,
  newFeedback,
  type FeedbackDraft,
  type FeedbackEnv,
  type Kind,
} from '../index';
import { idMaker, memberEnv, visitorEnv } from './fakes';

type Handler = {
  parse(body: unknown): { ok: true; value: unknown } | { ok: false; code: string };
  issueBody(input: unknown, reference: string): string;
};
// Loaded at run time (Babel strips its types); the type check does not reach Deno code.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const handler = require(
  path.resolve(__dirname, '../../../../supabase/functions/send-feedback/handler.ts'),
) as Handler;

/** What the function's parse() makes of the request sendFeedback sends for this draft. */
function parsed(draft: FeedbackDraft, env: FeedbackEnv): Record<string, unknown> {
  const result = handler.parse(feedbackRequest(newFeedback(draft, idMaker()), env));
  if (!result.ok) throw new Error(`the function refused the body: ${result.code}`);
  return result.value as Record<string, unknown>;
}

/**
 * Lines the screen shows in its own way: the kind and the area as pills over the
 * text, and the reference once it is sent. Any other line must have its row.
 */
const SHOWN_ELSEWHERE = new Set(['Reference', 'Type', 'Where']);

/** The "Added by the app" lines the function writes for this request, as label to value. */
function addedByTheApp(kind: Kind, env: FeedbackEnv): Map<string, string> {
  const value = parsed({ kind, text: 'Words', area: 'news' }, env);
  const body = handler.issueBody(value, '7KQ-4M2');
  const lines = body.slice(body.indexOf('### Added by the app')).split('\n');
  return new Map(
    lines.flatMap((line) => {
      const m = /^- ([^:]+): (.*)$/.exec(line);
      return m?.[1] && !SHOWN_ELSEWHERE.has(m[1]) ? [[m[1], m[2] ?? '']] : [];
    }),
  );
}

/** The review rows written the way the issue writes them (code spans stripped). */
function reviewAsIssue(kind: Kind, env: FeedbackEnv): Map<string, string> {
  return new Map(
    buildReview({ kind }, env).map((row): [string, string] => {
      switch (row.row) {
        case 'appVersion':
          return ['App version', `${row.version} (build ${row.build}), ${row.variant}`];
        case 'phone': {
          const { device } = row;
          const shown = device
            ? [device.browser, device.os].filter(Boolean).join(', ')
            : 'not given';
          return [row.web ? 'Browser' : 'Phone', shown];
        }
      }
    }),
  );
}

const unspan = (m: Map<string, string>) =>
  new Map([...m].map(([k, v]) => [k, v.replace(/`+/g, '')]));

describe("the function's parse() takes what sendFeedback sends", () => {
  it("a visitor's reply address", () => {
    const draft = { kind: 'problem', text: 'x', replyEmail: ' me@example.com ' } as const;
    expect(parsed(draft, visitorEnv)).toMatchObject({
      signedIn: false,
      replyEmail: 'me@example.com',
      allowEmail: false,
      deviceId: visitorEnv.deviceId,
    });
  });

  it("an idea's detail", () => {
    const draft = { kind: 'idea', text: 'x', detail: ' Read at night ' } as const;
    expect(parsed(draft, memberEnv)).toMatchObject({ detail: 'Read at night', device: null });
  });

  it("a member's screenshots", () => {
    const ids = ['aaaaaaaa-0000-4000-8000-00000000000a', 'bbbbbbbb-0000-4000-8000-00000000000b'];
    const screenshots = ids.map((mediaId, i) => ({ uri: `file:///s${i}.jpg`, mediaId }));
    expect(parsed({ kind: 'problem', text: 'x', screenshots }, memberEnv)).toMatchObject({
      screenshots: ids,
    });
  });

  it('a phone that reports odd details', () => {
    const device = { browser: `\t${'M'.repeat(80)}`, os: 'Linux\u001b 6' };
    expect(parsed({ kind: 'problem', text: 'x' }, { ...visitorEnv, device })).toMatchObject({
      device: { browser: 'M'.repeat(60), os: 'Linux 6' },
    });
  });
});

describe('buildReview', () => {
  test.each([
    ['a member', 'problem', memberEnv],
    ['a member with no phone details', 'problem', { ...memberEnv, device: null }],
    ['a visitor', 'problem', visitorEnv],
    ['a member', 'idea', memberEnv],
    ['a visitor', 'idea', visitorEnv],
  ] as const)("matches the function's issue for %s's %s", (_who, kind, env) => {
    expect(reviewAsIssue(kind, env)).toEqual(unspan(addedByTheApp(kind, env)));
  });

  it("a problem shows the version and the phone's system, never its model or who sent it", () => {
    expect(buildReview({ kind: 'problem' }, memberEnv)).toEqual([
      { row: 'appVersion', version: '1.0.0', build: '42', variant: 'prod' },
      { row: 'phone', web: false, device: { browser: null, os: 'Android 15' } },
    ]);
  });

  it('an idea shows the app version only', () => {
    expect(buildReview({ kind: 'idea' }, memberEnv)).toEqual([
      { row: 'appVersion', version: '1.0.0', build: '42', variant: 'prod' },
    ]);
  });

  it("a visitor's problem names the browser on web", () => {
    const rows = buildReview({ kind: 'problem' }, visitorEnv);
    expect(rows).toContainEqual({ row: 'phone', web: true, device: visitorEnv.device });
  });

  it('each value is the one sendFeedback puts in the request', () => {
    const item = newFeedback({ kind: 'problem', text: 'x' }, idMaker());
    const body = feedbackRequest(item, memberEnv) as {
      app: Record<string, string>;
      device: unknown;
    };
    const rows = buildReview(item, memberEnv);
    expect(rows[0]).toMatchObject({
      version: body.app.version,
      build: body.app.build,
      variant: body.app.variant,
    });
    expect(rows[1]).toMatchObject({ device: body.device });
  });
});
