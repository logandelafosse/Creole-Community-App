// The composer (K53): text, where it goes, its language and who posts it.
// Checks the post with validatePost, then makes one call to send:
// content.createPost. A refusal keeps everything as written.
import { listMyActors, type MyActor } from '@kv/actors';
import {
  CONTENT_LANGUAGES,
  createPost,
  isContentLanguage,
  POST_LIMITS,
  validatePost,
  type ContentLanguage,
  type CreatedPost,
  type PostErrors,
} from '@kv/content';
import { listPostableGroups, type PostableGroup } from '@kv/groups';
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term, uiLanguage, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Chip, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

type Props = {
  client: Client | null;
  /** Sent: the post's id and whether it is up or held; `open` is false once the screen closed. */
  onDone: (created: CreatedPost, open: boolean) => void;
  onCancel: () => void;
};

type Lists = { actors: MyActor[]; groups: PostableGroup[]; groupsError: string | null };

const LANGUAGE_KEYS = { en: 'language.en', fr: 'language.fr', lou: 'language.lou' } as const;

/** The message for each field error, with the limit it breaks. */
function messages(errors: PostErrors): Partial<Record<keyof PostErrors, TermRef>> {
  return {
    body: errors.body ? term('screens.compose.errors.empty') : undefined,
    text: errors.text
      ? term('screens.compose.errors.textTooLong', { max: POST_LIMITS.text })
      : undefined,
  };
}

function Section({ label, children }: { label: TermRef; children: ReactNode }) {
  return (
    <View className="gap-2" accessibilityRole="radiogroup" accessibilityLabel={shownLabel(label)}>
      <Text variant="title" accessibilityRole="header">
        <ShownText value={label} />
      </Text>
      <View className="flex-row flex-wrap gap-2">{children}</View>
    </View>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <Text tone="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
      {children}
    </Text>
  );
}

export function Composer({ client, onDone, onCancel }: Props) {
  const [text, setText] = useState('');
  const [groupId, setGroupId] = useState<string | null>(null);
  const [actingAs, setActingAs] = useState<string | null>(null);
  const [language, setLanguage] = useState<ContentLanguage>(() => {
    const ui = uiLanguage();
    return isContentLanguage(ui) ? ui : 'en';
  });
  const [lists, setLists] = useState<Lists | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<PostErrors>({});
  const [formError, setFormError] = useState<TermRef | string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const open = useRef(true);
  useEffect(
    () => () => {
      open.current = false;
    },
    [],
  );

  // Who I may post as, and where.
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    if (!client) return;
    let live = true;
    void Promise.all([listMyActors(client), listPostableGroups(client)]).then(
      ([actors, groups]) => {
        if (!live) return;
        if (!actors.ok || actors.value.length === 0) {
          setLoadError(actors.ok ? 'not_found' : actors.code);
          return;
        }
        setLoadError(null);
        setLists({
          actors: actors.value,
          groups: groups.ok ? groups.value : [],
          groupsError: groups.ok ? null : groups.code,
        });
      },
    );
    return () => {
      live = false;
    };
  }, [client, loads]);
  const reload = () => {
    setLoadError(null);
    setLoads((n) => n + 1);
  };

  // A choice the lists no longer offer (a group left, a page given up) is kept,
  // but nothing is chosen until the person picks again.
  const groups = lists?.groups ?? [];
  const actors = lists?.actors ?? [];
  const pages = actors.filter((a) => a.kind === 'page');
  const me = actors.find((a) => a.kind === 'member') ?? null;
  // When the groups couldn't be read, a chosen group isn't known to be gone:
  // Send waits for a retry.
  const groupUnread = Boolean(lists?.groupsError && groupId);
  const groupGone = Boolean(
    lists && !lists.groupsError && groupId && !groups.some((g) => g.id === groupId),
  );
  const pageGone = Boolean(lists && actingAs && !pages.some((p) => p.id === actingAs));

  async function send() {
    if (!client || !me || sending.current || groupGone || groupUnread || pageGone) return;
    setFormError(null);
    const found = validatePost({ text, link: '', photoCount: 0 });
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    sending.current = true;
    setBusy(true);
    const res = await createPost(client, {
      actingAs: actingAs ?? me.id,
      contentLanguage: language,
      text: text.trim() || null,
      groupId,
    });
    sending.current = false;
    if (!res.ok) {
      if (!open.current) return;
      setBusy(false);
      // A refusal keeps everything as written, with the reason in plain words.
      if (res.code !== 'forbidden') return setFormError(res.code);
      // The group or page may be gone since the lists were read.
      setFormError(term('screens.compose.errors.forbidden'));
      return reload();
    }
    onDone(res.value, open.current);
  }

  const shown = messages(errors);
  const canSend = Boolean(me) && !busy && !groupGone && !groupUnread && !pageGone;
  // The form shows once who I may post as is read.
  const ready = Boolean(client && lists && !loadError);

  let body: ReactNode;
  if (!client) {
    body = <Text tone="muted">{errorText('unavailable')}</Text>;
  } else if (loadError) {
    body = (
      <ErrorState
        title={errorText(loadError)}
        retryLabel={term('app.error.retry')}
        onRetry={reload}
      />
    );
  } else if (!ready) {
    body = <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  }

  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ScrollView
        contentContainerClassName="gap-5 p-4 pb-10"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <View className="flex-row items-center gap-2">
          <Text variant="display" accessibilityRole="header" className="flex-1">
            <ShownText value={term('screens.compose.title')} />
          </Text>
          <Button
            variant="ghost"
            label={term('screens.compose.cancel')}
            disabled={busy}
            onPress={onCancel}
          />
        </View>
        {body}
        {ready ? (
          <>
            <Input
              testID="compose-text"
              label={term('screens.compose.text')}
              placeholder={t('screens.compose.placeholder')}
              value={text}
              onChangeText={setText}
              editable={!busy}
              error={shown.text ?? shown.body}
              multiline
              textAlignVertical="top"
              className="min-h-32"
            />

            {(pages.length > 0 || pageGone) && me ? (
              <Section label={term('screens.compose.postAs')}>
                <Chip
                  role="radio"
                  disabled={busy}
                  label={term('screens.compose.myself')}
                  selected={actingAs === null}
                  onPress={() => setActingAs(null)}
                />
                {pages.map((page) => (
                  <Chip
                    key={page.id}
                    role="radio"
                    disabled={busy}
                    label={page.name ?? ''}
                    selected={actingAs === page.id}
                    onPress={() => setActingAs(page.id)}
                  />
                ))}
              </Section>
            ) : null}
            {pageGone ? <Alert>{t('screens.compose.pageGone')}</Alert> : null}

            <Section label={term('screens.compose.postTo')}>
              <Chip
                role="radio"
                disabled={busy}
                label={term('screens.compose.everyone')}
                selected={groupId === null}
                onPress={() => setGroupId(null)}
              />
              {groups.map((g) => (
                <Chip
                  key={g.id}
                  role="radio"
                  disabled={busy}
                  label={
                    g.visibility === 'private'
                      ? term('screens.compose.privateGroup', { name: g.name })
                      : g.name
                  }
                  selected={groupId === g.id}
                  onPress={() => setGroupId(g.id)}
                />
              ))}
            </Section>
            {groupGone ? <Alert>{t('screens.compose.groupGone')}</Alert> : null}
            {lists?.groupsError ? (
              <View className="gap-2">
                <Text tone="muted">{t('screens.compose.groupsError')}</Text>
                <Button
                  variant="secondary"
                  label={term('app.error.retry')}
                  onPress={reload}
                  className="self-start"
                />
              </View>
            ) : null}

            <Section label={term('screens.compose.language')}>
              {CONTENT_LANGUAGES.map((code) => (
                <Chip
                  key={code}
                  testID={`compose-language-${code}`}
                  role="radio"
                  disabled={busy}
                  label={term(LANGUAGE_KEYS[code])}
                  selected={language === code}
                  onPress={() => setLanguage(code)}
                />
              ))}
            </Section>

            {formError ? (
              <Alert>
                {typeof formError === 'string' ? (
                  errorText(formError)
                ) : (
                  <ShownText value={formError} />
                )}
              </Alert>
            ) : null}
            <View className="gap-3">
              <Text variant="caption" tone="muted">
                {t('screens.compose.filterNote')}
              </Text>
              <Button
                testID="compose-send"
                label={term(busy ? 'screens.compose.sending' : 'screens.compose.send')}
                accessibilityLabel={t('screens.compose.send')}
                disabled={!canSend}
                onPress={() => void send()}
                className="w-full"
              />
            </View>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
