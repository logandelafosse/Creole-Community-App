// The composer (K53): text, photos, a link, where it goes, its language and
// who posts it. Checks the post with validatePost, uploads picked photos
// through media, then makes one call to send: content.createPost. A refusal keeps the draft; the draft is also kept on the
// device, for the signed-in account, while writing and when the app goes to
// the background, and read back when the composer opens. A post whose answer
// never came keeps its key in the draft, so sending the same draft again, here
// or after the composer opens again, posts it once.
import { listMyActors, type MyActor } from '@kv/actors';
import {
  CONTENT_LANGUAGE_KEYS,
  CONTENT_LANGUAGES,
  createPost,
  isContentLanguage,
  MAX_POST_PHOTOS,
  POST_LIMITS,
  validatePost,
  type ContentLanguage,
  type CreatedPost,
  type PostErrors,
} from '@kv/content';
import { listPostableGroups, type PostableGroup } from '@kv/groups';
import { signedInAccount } from '@kv/identity';
import { isLostAnswer, type Client } from '@kv/kernel';
import { useSendKey } from '@kv/kernel/native';
import { errorText, shownLabel, t, term, uiLanguage, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Chip, ErrorState, FormScroll, Input, Text, ScreenTop } from '@kv/ui/native';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  composeEpoch,
  isEmptyDraft,
  type ComposeDraft,
  type ComposeStore,
  type DraftOwner,
} from './draft';
import { LinkField } from './LinkField';
import { PhotoStrip } from './PhotoStrip';
import { useLinkPreview } from './useLinkPreview';
import { usePhotos } from './usePhotos';

type Props = {
  client: Client | null;
  store: ComposeStore;
  /** Sent: the post's id and whether it is up or held; `open` is false once the screen closed. */
  onDone: (created: CreatedPost, open: boolean) => void;
  /** No answer came and the screen is closed: the post may be up. The draft is kept. */
  onUnsure: () => void;
  onCancel: () => void;
  /** Calls the listener when the app leaves the foreground. Tests pass their own. */
  onBackground?: (listener: () => void) => () => void;
  /** Opened from a group's page: that group is chosen, unless a saved draft is aimed elsewhere. */
  initialGroupId?: string | null;
  /** Opened from a page I manage (K80): post as that page, unless a saved draft says otherwise. */
  initialActingAs?: string | null;
};

type Lists = { actors: MyActor[]; groups: PostableGroup[]; groupsError: string | null };

/** How long after the last change the draft is saved. */
const SAVE_DELAY_MS = 1000;

function appBackground(listener: () => void): () => void {
  const sub = AppState.addEventListener('change', (state) => {
    if (state !== 'active') listener();
  });
  return () => sub.remove();
}

/** The message for each field error, with the limit it breaks. */
function messages(errors: PostErrors): Partial<Record<keyof PostErrors, TermRef>> {
  return {
    body: errors.body ? term('screens.compose.errors.empty') : undefined,
    text: errors.text
      ? term('screens.compose.errors.textTooLong', { max: POST_LIMITS.text })
      : undefined,
    link:
      errors.link === 'invalid'
        ? term('screens.compose.errors.linkInvalid')
        : errors.link
          ? term('screens.compose.errors.linkTooLong')
          : undefined,
    photos: errors.photos
      ? term('screens.compose.errors.tooManyPhotos', { max: MAX_POST_PHOTOS })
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

export function Composer({
  client,
  store,
  onDone,
  onUnsure,
  onCancel,
  onBackground = appBackground,
  initialGroupId = null,
  initialActingAs = null,
}: Props) {
  const [text, setText] = useState('');
  const [link, setLink] = useState('');
  const [linkOpen, setLinkOpen] = useState(false);
  const { preview, ask, addressOf } = useLinkPreview(client);
  const { photos, restore, add, remove, uploadAll, forgetUploads } = usePhotos();
  const [groupId, setGroupId] = useState<string | null>(initialGroupId);
  // A saved draft kept its own group over the one the composer was opened with.
  const [draftKept, setDraftKept] = useState(false);
  const [actingAs, setActingAs] = useState<string | null>(initialActingAs);
  // The same, for who a saved draft posts as over the page it was opened from.
  const [actingKept, setActingKept] = useState(false);
  const [language, setLanguage] = useState<ContentLanguage>(() => {
    const ui = uiLanguage();
    return isContentLanguage(ui) ? ui : 'en';
  });
  const [lists, setLists] = useState<Lists | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<PostErrors>({});
  const [formError, setFormError] = useState<TermRef | string | null>(null);
  const [busy, setBusy] = useState(false);
  // The form shows once the saved draft is read, so nothing typed is overwritten.
  const [restored, setRestored] = useState(!client);
  const account = useRef<DraftOwner | null>(null);
  const sending = useRef(false);
  const sendKey = useSendKey();
  const sent = useRef(false);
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

  // A saved choice the lists no longer offer (a group left, a page given up) is
  // kept, but nothing is chosen until the person picks again.
  const groups = lists?.groups ?? [];
  const actors = lists?.actors ?? [];
  const pages = actors.filter((a) => a.kind === 'page');
  const me = actors.find((a) => a.kind === 'member') ?? null;
  // When the groups couldn't be read, a saved group isn't known to be gone: Send
  // waits for a retry.
  const groupUnread = Boolean(lists?.groupsError && groupId);
  const groupGone = Boolean(
    lists && !lists.groupsError && groupId && !groups.some((g) => g.id === groupId),
  );
  const pageGone = Boolean(lists && actingAs && !pages.some((p) => p.id === actingAs));

  const draft: ComposeDraft = {
    text,
    link,
    groupId,
    actingAs,
    language,
    photos: photos.map((p) => ({ uri: p.uri, id: p.id })),
  };
  const latest = useRef(draft);
  // Saved only once the restored draft has rendered: before that, latest is the empty form.
  const restoreShown = useRef(false);
  useEffect(() => {
    latest.current = draft;
    restoreShown.current = restored;
  });
  const save = useCallback(() => {
    if (restoreShown.current && account.current && !sent.current) {
      const { unanswered } = sendKey;
      const kept = latest.current.photos.map((p) => (unanswered ? p : { uri: p.uri }));
      void store.saveDraft(account.current, { ...latest.current, photos: kept, unanswered });
    }
  }, [store, sendKey]);

  // The account's draft and the language it used last, read once.
  useEffect(() => {
    if (!client) return;
    let live = true;
    void (async () => {
      // Read first: a sign-out while the account is read leaves its owner out of date.
      const epoch = composeEpoch();
      const who = await signedInAccount(client);
      const [saved, last] = who
        ? await Promise.all([store.loadDraft(who), store.lastLanguage(who)])
        : [null, null];
      if (!live) return;
      account.current = who ? { account: who, epoch } : null;
      if (last) setLanguage(last);
      if (saved) {
        setText(saved.text);
        setLink(saved.link);
        setLinkOpen(saved.link !== '');
        restore(saved.photos);
        sendKey.resume(saved.unanswered ?? null);
        // Written text keeps where it was aimed: a group page doesn't move it.
        const keep = !isEmptyDraft(saved) && saved.groupId !== initialGroupId;
        setGroupId(initialGroupId === null || keep ? saved.groupId : initialGroupId);
        setDraftKept(initialGroupId !== null && keep);
        const keepAs = !isEmptyDraft(saved) && saved.actingAs !== initialActingAs;
        setActingAs(initialActingAs === null || keepAs ? saved.actingAs : initialActingAs);
        setActingKept(initialActingAs !== null && keepAs);
        setLanguage(saved.language);
      }
      setRestored(true);
    })();
    return () => {
      live = false;
    };
  }, [client, store, restore, sendKey, initialGroupId, initialActingAs]);

  // Kept on the device a moment after each change, when the app leaves the
  // foreground, and when the screen closes.
  const changes = JSON.stringify(draft);
  useEffect(() => {
    if (!restored) return;
    const timer = setTimeout(save, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [changes, restored, save]);
  useEffect(() => {
    const stop = onBackground(save);
    return () => {
      stop();
      save();
    };
  }, [save, onBackground]);

  function removeLink() {
    setLink('');
    setLinkOpen(false);
    setErrors((e) => ({ ...e, link: undefined }));
  }

  async function addPhoto() {
    setFormError(null);
    const res = await add();
    if (!res.ok) setFormError(res.code);
  }

  function discard() {
    setText('');
    setDraftKept(false);
    removeLink();
    restore([]);
    setErrors({});
    setFormError(null);
    sendKey.renew();
    void store.clearDraft();
  }

  async function send() {
    if (!client || !me || sending.current || groupGone || groupUnread || pageGone) return;
    setFormError(null);
    const found = validatePost({ text, link, photoCount: photos.length });
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    sending.current = true;
    setBusy(true);
    // Asked for beside the photos: Post can be tapped with the cursor still in the link.
    const address = addressOf(link);
    const photoIds = await uploadAll(client);
    // Closed while the photos went up: nothing was posted yet, so nothing is.
    if (!photoIds || !open.current) {
      sending.current = false;
      if (!open.current) return;
      setBusy(false);
      setFormError(term('screens.compose.errors.photosFailed'));
      return;
    }
    const sentLink = await address;
    // Another account signed in since the composer opened: the post isn't theirs.
    // Closed while that was read: another composer may hold a newer draft by now.
    const who = await signedInAccount(client);
    if (who !== account.current?.account || !open.current) {
      sending.current = false;
      if (open.current) setBusy(false);
      return;
    }
    const post = {
      actingAs: actingAs ?? me.id,
      contentLanguage: language,
      text: text.trim() || null,
      photoIds,
      link: sentLink,
      groupId,
    };
    const answer = sendKey.send(post, (key) => createPost(client, post, key));
    // The draft has its key before the answer comes, if the app is closed meanwhile.
    const posted = { ...draft, photos: photos.map((p, i) => ({ uri: p.uri, id: photoIds[i] })) };
    latest.current = posted;
    save();
    const res = await answer;
    sending.current = false;
    // Signed out meanwhile: the draft and the note are no longer this account's.
    if (account.current && account.current.epoch !== composeEpoch()) return;
    if (!res.ok) {
      if (!open.current) {
        if (isLostAnswer(res.code)) onUnsure();
        return;
      }
      setBusy(false);
      // The photos may be what was refused (gone, or not this account's): upload again.
      if (res.code === 'invalid' && photoIds.length > 0) forgetUploads();
      // A refusal keeps everything as written, with the reason in plain words.
      if (res.code !== 'forbidden') return setFormError(res.code);
      // The group or page may be gone since the lists were read.
      setFormError(term('screens.compose.errors.forbidden'));
      return reload();
    }
    sent.current = true;
    // Once closed, another composer may have saved a newer draft: that one stays.
    if (open.current || !account.current) await store.clearDraft();
    else await store.clearSent(account.current, posted);
    if (account.current) await store.saveLanguage(account.current, language);
    onDone(res.value, open.current);
  }

  const shown = messages(errors);
  const canSend = Boolean(me) && !busy && !groupGone && !groupUnread && !pageGone;
  // The form shows once the saved draft and who I may post as are read.
  const ready = Boolean(client && lists && restored && !loadError);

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
      <ScreenTop
        title={term('screens.compose.title')}
        action={{ label: term('screens.compose.cancel'), onPress: onCancel }}
      />
      <FormScroll testID="compose-scroll" contentContainerClassName="gap-5 px-4 pb-10 pt-3">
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

            <View className="flex-row flex-wrap gap-2">
              <Button
                testID="compose-add-photos"
                variant="secondary"
                label={term('screens.compose.addPhotos')}
                disabled={busy || photos.length >= MAX_POST_PHOTOS}
                onPress={() => void addPhoto()}
                className="flex-1"
              />
              {linkOpen ? null : (
                <Button
                  testID="compose-add-link"
                  variant="secondary"
                  label={term('screens.compose.addLink')}
                  disabled={busy}
                  onPress={() => setLinkOpen(true)}
                  className="flex-1"
                />
              )}
            </View>

            <PhotoStrip photos={photos} busy={busy} onRemove={remove} />
            {shown.photos ? (
              <Alert>
                <ShownText value={shown.photos} />
              </Alert>
            ) : null}

            {linkOpen ? (
              <LinkField
                value={link}
                onChange={setLink}
                onLeave={() => void ask(link)}
                preview={preview}
                error={shown.link}
                onRemove={removeLink}
                disabled={busy}
              />
            ) : null}

            {(pages.length > 0 || pageGone) && me ? (
              <Section label={term('screens.compose.postAs')}>
                <Chip
                  role="radio"
                  disabled={busy}
                  label={term('screens.compose.myself')}
                  selected={actingAs === null}
                  onPress={() => {
                    setActingAs(null);
                    setActingKept(false);
                  }}
                />
                {pages.map((page) => (
                  <Chip
                    key={page.id}
                    role="radio"
                    disabled={busy}
                    label={page.name ?? ''}
                    selected={actingAs === page.id}
                    onPress={() => {
                      setActingAs(page.id);
                      setActingKept(false);
                    }}
                  />
                ))}
              </Section>
            ) : null}
            {actingKept ? <Text tone="muted">{t('screens.compose.actingKept')}</Text> : null}
            {pageGone ? <Alert>{t('screens.compose.pageGone')}</Alert> : null}

            <Section label={term('screens.compose.postTo')}>
              <Chip
                role="radio"
                disabled={busy}
                label={term('screens.compose.everyone')}
                selected={groupId === null}
                onPress={() => {
                  setGroupId(null);
                  setDraftKept(false);
                }}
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
                  onPress={() => {
                    setGroupId(g.id);
                    setDraftKept(false);
                  }}
                />
              ))}
            </Section>
            {draftKept ? <Text tone="muted">{t('screens.compose.draftKept')}</Text> : null}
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
                  label={term(CONTENT_LANGUAGE_KEYS[code])}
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
              {isEmptyDraft(draft) ? null : (
                <Button
                  variant="secondary"
                  label={term('screens.compose.discard')}
                  disabled={busy}
                  onPress={discard}
                  className="w-full"
                />
              )}
            </View>
          </>
        ) : null}
      </FormScroll>
    </SafeAreaView>
  );
}
