// sync-sources, second handler (K78): the Nouzòt import. A run fetches the export
// (format below), keeps only the known keys of each row and calls api.import_source
// once, with the rows or the error code. The database validates every row, reports
// the rows that fail by list, index and external id, and does the rest.
//
// Export format, version 1 (ours, written for Nouzòt; [verify] against a real export):
//   { "resources":     [{ "external_id", "title", "type", "url", "description"?, "image_url"? }],
//     "organizations": [{ "external_id", "name", "type"?, "description"?,
//                         "contact"?: { "email"?, "phone"?, "website"?, "address"? },
//                         "links"?: ["https://..."] }] }
// `type` is a library type code (book, learning, video, music) for a resource and an
// organization type code (shops are `business`) for an organization.

import { err, ok, type Result } from '../_shared/result.ts';

export interface ImportInput {
  source_key: string;
  export_url: string;
  timeout_ms: number;
  max_bytes: number;
}

export interface ExportRows {
  resources: Array<Record<string, unknown>>;
  organizations: Array<Record<string, unknown>>;
}

/** A row the database refused: its list, its position there and its id if it had one. */
export interface RowFailure {
  list: 'resources' | 'organizations';
  index: number;
  external_id: string | null;
  reason: string;
}

export interface ImportCounts {
  resources: number;
  organizations: number;
  /** False on the backfill (the first run that went through): nothing was posted. */
  announced: boolean;
  failed: RowFailure[];
}

export interface ImportAdapter {
  /** api.import_source: imports the rows, or records the error code (then null). */
  importSource(
    sourceKey: string,
    rows: ExportRows | null,
    error: string | null,
  ): Promise<Result<ImportCounts | null>>;
  /** Logs the refused rows, by list, index and id only. */
  rowsFailed(failures: RowFailure[]): void;
}

export const MAX_ROWS = 10_000;

const RESOURCE_KEYS = ['external_id', 'title', 'type', 'url', 'description', 'image_url'];
const ORGANIZATION_KEYS = ['external_id', 'name', 'type', 'description', 'contact', 'links'];
const CONTACT_KEYS = ['email', 'phone', 'website', 'address'];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

// jsonb refuses U+0000, which would fail the whole RPC.
const clean = (v: unknown): unknown =>
  typeof v === 'string'
    ? v.replaceAll('\u0000', '')
    : Array.isArray(v)
      ? v.map(clean)
      : isRecord(v)
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]))
        : v;

/** The known keys of a row; anything else (a body, a note) is never sent. */
function pick(row: unknown, keys: string[]): Record<string, unknown> {
  if (!isRecord(row)) return {};
  const kept: Record<string, unknown> = {};
  for (const key of keys) if (key in row) kept[key] = clean(row[key]);
  if (isRecord(kept.contact)) kept.contact = pick(kept.contact, CONTACT_KEYS);
  return kept;
}

/** The rows of an export; err('not_json') or err('not_export') when it is not one. */
export function parseExport(text: string): Result<ExportRows> {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return err('not_json');
  }
  if (!isRecord(doc) || !Array.isArray(doc.resources) || !Array.isArray(doc.organizations)) {
    return err('not_export');
  }
  if (doc.resources.length > MAX_ROWS || doc.organizations.length > MAX_ROWS) {
    return err('too_many_rows');
  }
  return ok({
    resources: doc.resources.map((r) => pick(r, RESOURCE_KEYS)),
    organizations: doc.organizations.map((o) => pick(o, ORGANIZATION_KEYS)),
  });
}
