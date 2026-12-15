// Same shape as Result in packages/kernel: functions never throw on an expected
// failure, and `code` is a stable string (the i18n key `errors.<code>`).

export type Result<T> =
  { ok: true; value: T } | { ok: false; code: string; params?: Record<string, unknown> };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function err<T = never>(code: string, params?: Record<string, unknown>): Result<T> {
  return params ? { ok: false, code, params } : { ok: false, code };
}
