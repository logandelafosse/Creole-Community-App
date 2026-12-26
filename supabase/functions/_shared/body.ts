// Reads a request's body, up to a limit: a function's input is a few ids or some text, so a
// longer body is not one of ours and is not held in memory.

import { err, ok, type Result } from './result.ts';

/** Enough for every function that sets no limit of its own (spec.maxBodyBytes). */
export const MAX_BODY_BYTES = 64 * 1024;

/**
 * The body as text, '' when there is none. `body_too_large` as soon as the content-length
 * header, or the bytes read so far, go over the limit; the rest is not read.
 */
export async function readBody(req: Request, maxBytes: number): Promise<Result<string>> {
  if (Number(req.headers.get('content-length')) > maxBytes) return err('body_too_large');
  if (!req.body) return ok('');
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return ok(text + decoder.decode());
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return err('body_too_large');
    }
    text += decoder.decode(value, { stream: true });
  }
}
