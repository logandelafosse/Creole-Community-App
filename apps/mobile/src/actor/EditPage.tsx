// Edit a page I manage (K80): its name, description, kind, contact, links and
// hours. The server says whether I may; a refusal shows in plain words.
import {
  getActor,
  listOrganizationTypes,
  pageDraftOf,
  updatePage,
  type Actor,
  type PageDraft,
  type PageErrors,
} from '@kv/actors';
import { PageForm } from '@kv/actors/native';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { ErrorState, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';

import { pagesChanged } from './changed';

type Props = { client: Client | null; pageId: string; onSaved: () => void };

type Loaded = { page: Actor; types: string[] };

export function EditPage({ client, pageId, onSaved }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<PageDraft | null>(null);
  const [errors, setErrors] = useState<PageErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void Promise.all([getActor(client, pageId), listOrganizationTypes(client)]).then(
      ([page, types]) => {
        if (!live) return;
        if (!page.ok || page.value.kind !== 'page') {
          return setLoadError(page.ok ? 'not_found' : page.code);
        }
        setLoaded({ page: page.value, types: types.ok ? types.value : [] });
        setDraft(pageDraftOf(page.value));
      },
    );
    return () => {
      live = false;
    };
  }, [client, pageId, attempt]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (loadError) {
    return (
      <ErrorState
        title={errorText(loadError)}
        retryLabel={term('app.error.retry')}
        onRetry={() => {
          setLoadError(null);
          setAttempt((a) => a + 1);
        }}
      />
    );
  }
  if (!loaded || !draft) return <ActivityIndicator accessibilityLabel={t('app.loading')} />;

  const save = async () => {
    setBusy(true);
    setFormError(null);
    const res = await updatePage(client, loaded.page, draft);
    setBusy(false);
    if (!res.ok) {
      const fields = res.params?.fields as PageErrors | undefined;
      setErrors(fields ?? {});
      if (!fields) setFormError(res.code);
      return;
    }
    setErrors({});
    pagesChanged();
    onSaved();
  };

  return (
    <PageForm
      draft={draft}
      onChange={setDraft}
      types={loaded.types}
      errors={errors}
      formError={formError}
      submitLabel={term('screens.pageEdit.save')}
      onSubmit={() => void save()}
      busy={busy}
    />
  );
}
