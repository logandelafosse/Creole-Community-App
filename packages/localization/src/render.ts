// Push text (K71): the title and body of one notification's push, in the
// recipient's UI language. The same rule as t(): fr, lou or es text only for a key
// checked.json lists, otherwise English. Pushes carry no marker.
//
// Pure and without imports, because Edge Functions load this file from Deno
// (supabase/functions/_shared/catalog.ts) with the same catalog files.
//
// Params are names only (`name`: the actor, `group`: a group's name), never
// member text. A missing actor reads as "Someone"; any other missing name
// gives null (no push), so no push reads with a gap. Preview rule, a placeholder until Logan decides: a message push
// names the sender and never shows the message. A push about a decision (a warning, a hidden
// post or comment, an answer to a join request) says only that there is one: a phone's lock
// screen can be read by others, and the inbox has the rest.

/** Notification types that have push text: `push.<type>.title` and `.body`. */
export const PUSH_TYPES = [
  'new_message',
  'reply',
  'new_follower',
  'join_request',
  'event_changed',
  'event_cancelled',
  'event_reminder',
  'join_answer',
  'content_hidden',
  'warning',
] as const;

export type PushText = { title: string; body: string };
export type PushParams = Readonly<Record<string, string | number | undefined>>;
export type RenderMessage = (
  lang: string | null | undefined,
  type: string,
  params: PushParams,
) => PushText | null;

const isPushType = (type: string): boolean => (PUSH_TYPES as readonly string[]).includes(type);

function lookup(tree: unknown, key: string): string | undefined {
  let node: unknown = tree;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, part)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' && node !== '' ? node : undefined;
}

/** Fills `{{name}}` slots; null when a slot has no value (a gap would read badly). */
function fill(text: string, params: PushParams): string | null {
  let missing = false;
  const out = text.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_whole, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    if (value === undefined || value === '') missing = true;
    return value === undefined ? '' : String(value);
  });
  return missing ? null : out;
}

/**
 * A renderMessage over the given catalogs (by language) and checked keys. A
 * missing language, or one without checked text for a key, gives English; a
 * type with no push text gives null.
 */
export function makeRenderMessage(
  catalogs: Readonly<Record<string, unknown>>,
  checked: Readonly<Record<string, readonly string[] | undefined>>,
): RenderMessage {
  const text = (lang: string, key: string): string | undefined => {
    const own =
      lang !== 'en' && Object.hasOwn(checked, lang) && (checked[lang] ?? []).includes(key)
        ? lookup(catalogs[lang], key)
        : undefined;
    return own ?? lookup(catalogs.en, key);
  };
  return (lang, type, params) => {
    if (!isPushType(type)) return null;
    const language = lang ?? 'en';
    const title = text(language, `push.${type}.title`);
    const body = text(language, `push.${type}.body`);
    if (title === undefined || body === undefined) return null;
    const name = params.name === undefined || params.name === '' ? undefined : params.name;
    const vars = { ...params, name: name ?? text(language, 'push.someone') ?? '' };
    const filled = { title: fill(title, vars), body: fill(body, vars) };
    // A join request whose group is gone has no group name: no push.
    return filled.title === null || filled.body === null
      ? null
      : { title: filled.title, body: filled.body };
  };
}
