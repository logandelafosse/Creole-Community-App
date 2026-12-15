// Rules every function must meet. functions_test.ts runs these over every
// directory under supabase/functions (except _shared and other _ folders).

import { CALLER_KINDS } from './caller.ts';

export const REQUIRED_FILES = ['index.ts', 'handler.ts', 'adapter.ts'] as const;

export interface FunctionFacts {
  /** Directory name. */
  name: string;
  /** File names in the directory. */
  files: readonly string[];
  /** The module exported by handler.ts. */
  handler: Record<string, unknown>;
  /** Source of handler.ts. */
  handlerSource: string;
  /** Source of index.ts. */
  indexSource: string;
}

export function functionProblems(f: FunctionFacts): string[] {
  const problems: string[] = [];
  for (const file of REQUIRED_FILES) {
    if (!f.files.includes(file)) problems.push(`${f.name}: missing ${file}`);
  }

  const spec = f.handler.spec as { name?: unknown; callers?: unknown } | undefined;
  if (!spec || typeof spec !== 'object') {
    problems.push(`${f.name}: handler.ts does not export spec`);
    return problems;
  }
  if (spec.name !== f.name) problems.push(`${f.name}: spec.name is not the directory name`);
  const callers = spec.callers;
  if (!Array.isArray(callers) || callers.length === 0) {
    problems.push(`${f.name}: no caller check (spec.callers is empty)`);
  } else {
    for (const c of callers) {
      if (!(CALLER_KINDS as readonly unknown[]).includes(c)) {
        problems.push(`${f.name}: unknown caller kind ${String(c)}`);
      }
    }
  }

  // handler.ts is pure: no secrets, no network, no service client.
  if (/Deno\.env|fetch\(|_shared\/service\.ts|@supabase\/supabase-js/.test(f.handlerSource)) {
    problems.push(`${f.name}: handler.ts makes outside calls; move them to adapter.ts`);
  }
  // index.ts must go through serve(), which runs the caller check.
  if (!/\bserve\(\s*spec\b/.test(f.indexSource) || /Deno\.serve\(/.test(f.indexSource)) {
    problems.push(`${f.name}: index.ts must call serve(spec, ...) from _shared/serve.ts`);
  }
  return problems;
}
