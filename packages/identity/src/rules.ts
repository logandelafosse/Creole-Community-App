// The community rules (K31). The server picks the body for the language and
// records acceptances; this file only calls it and shapes the answers.
import { err, ok, type Client, type Result } from '@kv/kernel';
import { isUiLanguage, type UiLanguage } from '@kv/localization';

import { isAccessState, type AccessState } from './gate';

export type Rules = {
  version: number;
  body: string;
  /** The language of `body`: the one asked for, or English when it has no body in that language. */
  bodyLang: UiLanguage;
  accepted: boolean;
};

/** The current rules in `lang`. `not_found` when no version is published. */
export async function getRules(client: Client, lang: UiLanguage): Promise<Result<Rules>> {
  const res = await client.rpc('get_rules', { lang });
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row) return err('not_found');
  return ok({
    version: row.version,
    body: row.body,
    bodyLang: isUiLanguage(row.body_lang) ? row.body_lang : 'en',
    accepted: row.accepted,
  });
}

/**
 * Accepts the given rules version. `rules_outdated` when a newer version was
 * published since it was read; read the rules again then.
 */
export async function acceptRules(client: Client, version: number): Promise<Result<AccessState>> {
  const res = await client.rpc('accept_rules', { version });
  if (!res.ok) return res;
  return isAccessState(res.value) ? ok(res.value) : err('unknown');
}

/** Admin: publishes a new version; every member accepts it again before taking part. */
export async function publishRules(
  client: Client,
  bodies: { en: string; fr?: string; lou?: string },
): Promise<Result<number>> {
  return client.rpc('publish_rules', {
    body_en: bodies.en,
    ...(bodies.fr !== undefined ? { body_fr: bodies.fr } : {}),
    ...(bodies.lou !== undefined ? { body_lou: bodies.lou } : {}),
  });
}
