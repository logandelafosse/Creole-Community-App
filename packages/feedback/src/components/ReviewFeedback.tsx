import Ionicons from '@expo/vector-icons/Ionicons';
import { useRequestGate, type Client } from '@kv/kernel';
import { shownLabel, t, term } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { color } from '@kv/ui';
import {
  announce,
  Button,
  Card,
  decorative,
  Input,
  moveFocus,
  SwitchRow,
  Text,
  useColorScheme,
} from '@kv/ui/native';
import { uploadFromDevice } from '@kv/media/native';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Image, View, type TextInput } from 'react-native';

import {
  editFeedback,
  isReplyEmail,
  type FeedbackDraft,
  type FeedbackEnv,
  type Screenshot,
  type WaitingItem,
} from '../item';
import { useFeedbackMemberCode, useFeedbackSettings } from '../hooks';
import { buildReview, type ReviewRow } from '../review';
import type { ScreenshotUpload } from '../screenshots';
import { afterSend, type SendTimer } from '../send';
import { getFeedbackQuota } from '../server';
import type { FeedbackOwner, FeedbackStore } from '../store';
import { submitWithScreenshots, type Submitted } from '../submit';
import { FeedbackLayout, FeedbackTop } from './FeedbackLayout';
import { SendProblemActions, SendProblemAlert, type Failed } from './SendProblem';

export type ReviewFeedbackProps = {
  client: Client | null;
  store: FeedbackStore;
  owner: FeedbackOwner;
  item: WaitingItem;
  env: FeedbackEnv;
  /** Ids for a new idempotency key, when a change follows an admitted send. */
  makeId: () => string;
  onEdit: () => void;
  onBack: () => void;
  onSent: (reference: string) => void;
  /** The item as a send that did not finish left it (kept waiting), for Edit. */
  onKept?: (item: WaitingItem) => void;
  /** The item with a visitor's reply address as typed, so Edit and Check keep it. */
  onChange?: (item: WaitingItem) => void;
  /** Okay or Save for later: back where the member came from; the item stays saved. */
  onDone: () => void;
  /** "See your feedback" (members). */
  onHistory: () => void;
  /** "Sign in", after the session ended while sending. */
  onSignIn: () => void;
  /** A send starts: the screen's owner must stay until it ends (the session may end first). */
  onSendStart?: () => void;
  /** A send ended any way but Sent (onSent covers Sent). */
  onSendEnd?: (state: Failed) => void;
  /** Tests pass their own. */
  timer?: SendTimer;
  /** Uploads a screenshot at send time; tests pass their own. */
  upload?: ScreenshotUpload;
};

/**
 * "Check before you send" (US-FB-06, US-FB-07): what the member wrote and
 * every line the app adds. Only the press of "Send to the team", or of "Try
 * again" after a send that did not go through, sends. A send that ends any
 * other way than Sent shows its own state (US-FB-08 to US-FB-11).
 */
export function ReviewFeedback(props: ReviewFeedbackProps) {
  const { client, store, owner, env, makeId, onEdit, onBack, onSent, onKept, timer } = props;
  const upload =
    props.upload ?? ((uri: string) => uploadFromDevice(client as Client, uri, 'feedback'));
  const scheme = useColorScheme();
  const gate = useRequestGate(owner.account);
  const [sending, setSending] = useState(false);
  // How the last send ended, and how many have ended so (focus moves each time).
  const [failed, setFailed] = useState<{ state: Failed; n: number } | null>(null);
  // Feedback sent today, for the daily limit; null until read.
  const [used, setUsed] = useState<number | null>(null);
  const [allowEmail, setAllowEmail] = useState(props.item.allowEmail);
  // A visitor's "Email for a reply" (US-FB-13), and whether its shape failed the check.
  const [replyEmail, setReplyEmail] = useState(props.item.replyEmail ?? '');
  const [replyBad, setReplyBad] = useState(false);
  const replyRef = useRef<ComponentRef<typeof TextInput>>(null);
  // What a send left of the screenshots: a file that has gone is taken out.
  const [shots, setShots] = useState<Screenshot[]>(props.item.screenshots);
  // Taken out before: by a send, or by the stored copy (a web page reloaded).
  const [gone, setGone] = useState((props.item.lostScreenshots ?? 0) > 0);
  // The item as the last send left it (admitted once, admitted for good).
  const item = useRef(props.item);
  const busy = useRef(false);
  const alert = useRef<ComponentRef<typeof View>>(null);
  const member = env.signedIn;
  // A member's problem lists their code (US-FB-06): the one the server attaches,
  // read from it. Until read, or when the read fails, the row says it is added
  // when sent. With member codes off (the setting, or no code read) no row.
  const wantsCode = member && props.item.kind === 'problem';
  // A read that failed is read again on the next press of Send or Try again.
  const [codeAttempt, setCodeAttempt] = useState(0);
  const codeRead = useFeedbackMemberCode(wantsCode ? client : null, owner.account, codeAttempt);
  const settings = useFeedbackSettings(wantsCode ? client : null, owner.account);
  const codeOff =
    settings?.attachMemberCode === false || (codeRead.state === 'read' && codeRead.code === null);
  const shown: FeedbackEnv = {
    ...env,
    memberCode: codeRead.state === 'read' ? codeRead.code : null,
  };
  const rows = buildReview(props.item, shown).filter(
    // Every value the phone sends is listed, a visitor's app language too. A
    // visitor's member-code line in the issue only says "signed out" and
    // carries nothing about them, so it is not listed.
    (r) => r.row !== 'memberCode' || (member && !codeOff),
  );
  // The alert takes focus each time a send ends that way, as Sent's heading does.
  useEffect(() => {
    if (failed) moveFocus(alert.current);
  }, [failed]);

  function send() {
    if (!client || busy.current) return;
    // Shape only; nothing goes out until it is an address or empty.
    if (!member && !isReplyEmail(replyEmail)) {
      setReplyBad(true);
      replyRef.current?.focus();
      return;
    }
    busy.current = true;
    if (codeRead.state === 'failed') setCodeAttempt((n) => n + 1);
    props.onSendStart?.();
    setSending(true);
    setGone(false);
    announce(shownLabel(term('feedback.review.keepOpen')));
    const wanted = member && allowEmail;
    const reply = member ? null : replyEmail.trim() || null;
    // The member has seen the note on screenshots taken out; the item drops it.
    if (item.current.lostScreenshots !== undefined) {
      const { lostScreenshots: _seen, ...seen } = item.current;
      item.current = seen;
    }
    // Turning the switch, or a new reply address, after a send the server may
    // have admitted makes a new key (editFeedback): the server would answer the
    // old key with the item as first sent, without the change. Never admitted,
    // the key stays.
    const changes: Partial<FeedbackDraft> = {};
    if (wanted !== item.current.allowEmail) changes.allowEmail = wanted;
    if (reply !== item.current.replyEmail) changes.replyEmail = reply;
    const ready =
      Object.keys(changes).length === 0
        ? item.current
        : editFeedback(item.current, changes, makeId);
    const done = ({ outcome, item: kept, gone: dropped }: Submitted) => {
      busy.current = false;
      setSending(false);
      if (outcome.state === 'sent') return onSent(outcome.reference);
      props.onSendEnd?.(outcome.state);
      item.current = afterSend(kept, outcome);
      onKept?.(item.current);
      setShots(kept.screenshots);
      setGone(dropped > 0);
      // A screenshot that has gone sends nothing: the review shows the notice.
      if (dropped > 0) return setFailed(null);
      setFailed((was) => ({ state: outcome.state, n: (was?.n ?? 0) + 1 }));
      // The limit names today's count, from the server (members only).
      if (outcome.state === 'limit' && member) {
        void gate.latest(
          'quota',
          () => getFeedbackQuota(client),
          (q) => setUsed(q.ok ? q.value.used : null),
        );
      }
    };
    void gate
      .serial(
        'send',
        () => submitWithScreenshots(client, store, owner, ready, env, upload, timer),
        done,
      )
      .catch(() => done({ outcome: { state: 'retry', admitted: false }, item: ready, gone: 0 }));
  }

  // What was written and everything the app adds, before a send ends badly.
  const review = (
    <>
      <Card className="gap-2">
        <View className="flex-row items-center justify-between">
          <Text variant="title" accessibilityRole="header">
            <Term k="feedback.review.yours" />
          </Text>
          <Button
            variant="ghost"
            label={term('feedback.review.edit')}
            disabled={sending}
            onPress={onEdit}
            className="px-3"
          />
        </View>
        <View className="flex-row flex-wrap gap-2">
          <Pill tone="info" text={t(`feedback.kinds.${props.item.kind}`)} />
          {props.item.area ? <Pill text={t(`feedback.areas.${props.item.area}`)} /> : null}
        </View>
        <Text>{props.item.text}</Text>
        {props.item.detail ? <Text tone="muted">{props.item.detail}</Text> : null}
        {shots.length > 0 ? (
          <View className="flex-row flex-wrap gap-2 pt-1">
            {shots.map((shot, i) => (
              <View
                key={`${i}-${shot.uri ?? shot.mediaId}`}
                className="rounded-row border-border dark:border-border-dark bg-muted dark:bg-muted-dark h-24 w-14 overflow-hidden border"
              >
                {shot.uri ? (
                  <Image
                    source={{ uri: shot.uri }}
                    resizeMode="cover"
                    accessible
                    accessibilityRole="image"
                    accessibilityLabel={t('feedback.screenshots.item', { n: i + 1 })}
                    accessibilityIgnoresInvertColors
                    className="h-full w-full"
                  />
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
        {gone ? (
          <Text variant="caption" tone="destructive" accessibilityRole="alert">
            <Term k="feedback.screenshots.gone" />
          </Text>
        ) : null}
      </Card>
      <Card className="gap-2.5">
        <Text variant="title" accessibilityRole="header">
          <Term k="feedback.review.added" />
        </Text>
        <View className="gap-1.5">
          {rows.map((r) => (
            <Row key={r.row} row={r} />
          ))}
        </View>
        {rows.some((r) => r.row === 'memberCode') ? (
          <Text variant="caption" tone="muted">
            <Term k="feedback.review.codeNote" />
          </Text>
        ) : null}
      </Card>
      {member ? null : (
        <View className="gap-2">
          <Input
            ref={replyRef}
            label={term('feedback.review.replyEmail')}
            placeholder={t('feedback.review.replyPlaceholder')}
            value={replyEmail}
            onChangeText={(v) => {
              setReplyEmail(v);
              setReplyBad(false);
              props.onChange?.({ ...item.current, replyEmail: v.trim() || null });
            }}
            editable={!sending}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            textContentType="emailAddress"
            error={replyBad ? term('feedback.review.replyInvalid') : undefined}
          />
          <Text variant="caption" tone="muted" className="mx-1">
            <Term k="feedback.review.replyNote" />
          </Text>
        </View>
      )}
      {member ? (
        <Card className="gap-1 py-3">
          <SwitchRow
            label={term('feedback.review.email')}
            value={allowEmail}
            onValueChange={setAllowEmail}
            disabled={sending}
          />
          <Text variant="caption" tone="muted">
            <Term k="feedback.review.emailNote" />
          </Text>
        </Card>
      ) : null}
      <View className="mx-1 flex-row items-start gap-2">
        <Ionicons
          name="lock-closed-outline"
          size={18}
          color={color('muted-foreground', scheme)}
          {...decorative}
        />
        <Text variant="caption" tone="muted" className="flex-1">
          <Term k="feedback.review.who" />
        </Text>
      </View>
    </>
  );

  /** Kept waiting, as saved for later, and back where the member came from. */
  function saveForLater() {
    void store.save(owner, item.current, 'later');
    props.onDone();
  }

  return (
    <FeedbackLayout
      top={<FeedbackTop title={term('feedback.review.title')} onBack={onBack} />}
      footer={
        <>
          {/* Mounted before the send, so the web and Android read the note when it appears. */}
          <View accessibilityLiveRegion="polite">
            {sending ? (
              <Text variant="caption" tone="muted">
                <Term k="feedback.review.keepOpen" />
              </Text>
            ) : null}
          </View>
          {failed ? (
            <SendProblemActions
              state={failed.state}
              member={member}
              sending={sending}
              onTryAgain={send}
              onSaveForLater={saveForLater}
              onDone={props.onDone}
              onHistory={props.onHistory}
              onSignIn={props.onSignIn}
              onEdit={onEdit}
            />
          ) : (
            <Button
              testID="feedback-send"
              label={term(sending ? 'feedback.review.sending' : 'feedback.review.send')}
              disabled={sending || !client}
              accessibilityState={{ busy: sending }}
              onPress={send}
            />
          )}
        </>
      }
    >
      {failed ? (
        <>
          <View className="rounded-card bg-muted dark:bg-muted-dark gap-2 p-4">
            <View className="flex-row flex-wrap gap-2">
              <Pill tone="info" text={t(`feedback.kinds.${props.item.kind}`)} />
              {props.item.area ? (
                <Pill tone="card" text={t(`feedback.areas.${props.item.area}`)} />
              ) : null}
            </View>
            {/* a11y-allow-line-cut: the whole text is under Your feedback, and under Edit. */}
            <Text numberOfLines={3}>{props.item.text}</Text>
          </View>
          <SendProblemAlert state={failed.state} member={member} used={used} alertRef={alert} />
        </>
      ) : (
        review
      )}
    </FeedbackLayout>
  );
}

const PILL = {
  info: 'bg-info-soft dark:bg-info-soft-dark rounded-full px-3 py-1',
  muted: 'bg-muted dark:bg-muted-dark rounded-full px-3 py-1',
  // On the sand summary after a send that did not go through.
  card: 'bg-card dark:bg-card-dark rounded-full px-3 py-1',
};

function Pill({ text, tone = 'muted' }: { text: string; tone?: keyof typeof PILL }) {
  return (
    <View className={PILL[tone]}>
      <Text
        variant="caption"
        tone="inherit"
        className={
          tone === 'info'
            ? 'font-body-bold text-info-ink dark:text-info-ink-dark'
            : 'font-body-bold text-foreground dark:text-foreground-dark'
        }
      >
        {text}
      </Text>
    </View>
  );
}

/** One "Added for you" line: what the function puts under "Added by the app". */
function Row({ row }: { row: ReviewRow }) {
  const [label, value] = ((): [string, string] => {
    switch (row.row) {
      case 'appVersion':
        return [t('feedback.review.appVersion'), t('feedback.review.appVersionValue', row)];
      case 'phone':
        return [
          t(row.web ? 'feedback.review.browser' : 'feedback.review.phone'),
          row.device ? `${row.device.model}, ${row.device.os}` : t('feedback.review.notGiven'),
        ];
      case 'appLanguage':
        return [t('language.label'), t(`language.${row.language}`)];
      case 'memberCode':
        return [t('feedback.review.memberCode'), row.code ?? t('feedback.review.memberCodeLater')];
    }
  })();
  return (
    <View className="flex-row flex-wrap gap-x-3">
      <Text variant="caption" tone="muted" className="w-32">
        {label}
      </Text>
      <Text variant="caption" className="font-body-bold flex-1">
        {value}
      </Text>
    </View>
  );
}
