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
  focusTarget,
  moveFocus,
  SwitchRow,
  Text,
} from '@kv/ui/native';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { useColorScheme, View } from 'react-native';

import { editFeedback, type FeedbackEnv, type WaitingItem } from '../item';
import { buildReview, type ReviewRow } from '../review';
import { afterSend, type SendOutcome, type SendTimer } from '../send';
import type { FeedbackOwner, FeedbackStore } from '../store';
import { submitFeedback } from '../submit';
import { FeedbackLayout, FeedbackTop } from './FeedbackLayout';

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
  /** Tests pass their own. */
  timer?: SendTimer;
};

type Phase = 'ready' | 'sending' | 'notSent';

/**
 * "Check before you send" (US-FB-06, US-FB-07): what the member wrote and
 * every line the app adds. Only the press of "Send to the team" sends.
 */
export function ReviewFeedback(props: ReviewFeedbackProps) {
  const { client, store, owner, env, makeId, onEdit, onBack, onSent, onKept, timer } = props;
  const scheme = useColorScheme();
  const gate = useRequestGate(owner.account);
  const [phase, setPhase] = useState<Phase>('ready');
  const [allowEmail, setAllowEmail] = useState(props.item.allowEmail);
  // The item as the last send left it (admitted once, admitted for good).
  const item = useRef(props.item);
  const busy = useRef(false);
  const notSent = useRef<ComponentRef<typeof View>>(null);
  const member = env.signedIn;
  const rows = buildReview(props.item, env).filter(
    // Every value the phone sends is listed, a visitor's app language too. A
    // visitor's member-code line in the issue only says "signed out" and
    // carries nothing about them, so it is not listed.
    (r) => member || r.row !== 'memberCode',
  );
  const sending = phase === 'sending';
  // "Not sent yet" takes focus each time it appears, as Sent's heading does.
  useEffect(() => {
    if (phase === 'notSent') moveFocus(notSent.current);
  }, [phase]);

  function send() {
    if (!client || busy.current) return;
    busy.current = true;
    setPhase('sending');
    announce(shownLabel(term('feedback.review.keepOpen')));
    const wanted = member && allowEmail;
    // Turning the switch after a send the server may have admitted makes a new
    // key (editFeedback): the server would answer the old key with the item as
    // first sent, without the new email choice. Never admitted, the key stays.
    const ready =
      wanted === item.current.allowEmail
        ? item.current
        : editFeedback(item.current, { allowEmail: wanted }, makeId);
    const done = (outcome: SendOutcome) => {
      busy.current = false;
      if (outcome.state === 'sent') return onSent(outcome.reference);
      item.current = afterSend(ready, outcome);
      onKept?.(item.current);
      setPhase('notSent');
    };
    // FB11 shows each state that is not sent; until then one note says it was kept.
    void gate
      .serial('send', () => submitFeedback(client, store, owner, ready, env, timer), done)
      .catch(() => done({ state: 'retry', admitted: false }));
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
          <Button
            label={term(sending ? 'feedback.review.sending' : 'feedback.review.send')}
            disabled={sending || !client}
            accessibilityState={{ busy: sending }}
            onPress={send}
          />
        </>
      }
    >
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
      {phase === 'notSent' ? (
        <View
          ref={notSent}
          accessible
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          className="rounded-row bg-muted dark:bg-muted-dark gap-1 p-4"
          {...focusTarget}
        >
          <Text variant="label">
            <Term k="feedback.review.notSentTitle" />
          </Text>
          <Text variant="caption" tone="muted">
            <Term k="feedback.review.notSentBody" />
          </Text>
        </View>
      ) : null}
    </FeedbackLayout>
  );
}

function Pill({ text, tone }: { text: string; tone?: 'info' }) {
  return (
    <View
      className={
        tone === 'info'
          ? 'bg-info-soft dark:bg-info-soft-dark rounded-full px-3 py-1'
          : 'bg-muted dark:bg-muted-dark rounded-full px-3 py-1'
      }
    >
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
