import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, term, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { color } from '@kv/ui';
import { Button, decorative, focusTarget, Text, useColorScheme } from '@kv/ui/native';
import type { ComponentProps, ComponentRef, Ref } from 'react';
import { View } from 'react-native';

import type { SendState } from '../send';

/** Each way a send can end that is not Sent. */
export type Failed = Exclude<SendState['state'], 'sent'>;

type Tone = 'info' | 'bad' | 'accent';
type Look = { tone: Tone; icon: ComponentProps<typeof Ionicons>['name'] };

const LOOK: Record<Failed, Look> = {
  offline: { tone: 'info', icon: 'cloud-offline-outline' },
  retry: { tone: 'bad', icon: 'alert-circle-outline' },
  limit: { tone: 'accent', icon: 'time-outline' },
  signedOut: { tone: 'info', icon: 'person-outline' },
  invalid: { tone: 'bad', icon: 'alert-circle-outline' },
  personal: { tone: 'accent', icon: 'eye-outline' },
  off: { tone: 'info', icon: 'pause-circle-outline' },
};

const BOX: Record<Tone, string> = {
  info: 'bg-info-soft dark:bg-info-soft-dark',
  bad: 'bg-destructive-soft dark:bg-destructive-soft-dark',
  accent: 'bg-accent-soft dark:bg-accent-soft-dark',
};
const INK: Record<Tone, string> = {
  info: 'text-info-ink dark:text-info-ink-dark',
  bad: 'text-foreground dark:text-foreground-dark',
  accent: 'text-foreground dark:text-foreground-dark',
};

/** The alert's heading and line: the daily limit names today's count when it is known. */
function copy(state: Failed, member: boolean, used: number | null): [TermRef, TermRef] {
  switch (state) {
    case 'offline':
      return [
        term('feedback.state.offlineTitle'),
        term(member ? 'feedback.state.offlineBody' : 'feedback.state.offlineVisitor'),
      ];
    case 'retry':
      return [term('feedback.state.retryTitle'), term('feedback.state.retryBody')];
    case 'limit':
      return [
        used === null
          ? term('feedback.state.limitReached')
          : used === 1
            ? term('feedback.state.limitOnce')
            : term('feedback.state.limitTitle', { count: used }),
        term('feedback.state.limitBody'),
      ];
    case 'signedOut':
      return [term('feedback.state.signedOutTitle'), term('feedback.state.signedOutBody')];
    case 'invalid':
      return [term('feedback.state.invalidTitle'), term('feedback.state.invalidBody')];
    case 'personal':
      return [term('feedback.state.personalTitle'), term('feedback.state.personalBody')];
    case 'off':
      return [
        term('feedback.state.offTitle'),
        term(member ? 'feedback.state.offBody' : 'feedback.state.offVisitor'),
      ];
  }
}

export type SendProblemAlertProps = {
  state: Failed;
  member: boolean;
  /** Feedback sent today, for the daily limit; null until read, or for a visitor. */
  used: number | null;
  /** Focus moves here each time a send ends this way (US-FB-15). */
  alertRef: Ref<ComponentRef<typeof View>>;
};

/** "You're offline", "It didn't go through" and the rest (States and Checks artboards). */
export function SendProblemAlert({ state, member, used, alertRef }: SendProblemAlertProps) {
  const scheme = useColorScheme();
  const { tone, icon } = LOOK[state];
  const [title, body] = copy(state, member, used);
  return (
    <View
      ref={alertRef}
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      accessibilityLabel={`${shownLabel(title)}. ${shownLabel(body)}`}
      className={`rounded-row flex-row gap-3 p-4 ${BOX[tone]}`}
      {...focusTarget}
    >
      <View className="pt-px" {...decorative}>
        <Ionicons
          name={icon}
          size={22}
          color={color(tone === 'info' ? 'info-ink' : 'foreground', scheme)}
        />
      </View>
      <View className="flex-1 gap-1">
        <Text variant="label" tone="inherit" className={INK[tone]}>
          <ShownText value={title} />
        </Text>
        <Text variant="caption" tone="inherit" className={INK[tone]}>
          <ShownText value={body} />
        </Text>
      </View>
    </View>
  );
}

export type SendProblemActionsProps = {
  state: Failed;
  member: boolean;
  /** Try again is on its way: its button says Sending… and nothing can be pressed. */
  sending: boolean;
  onTryAgain: () => void;
  onSaveForLater: () => void;
  /** Okay: back where the member came from; the item stays saved. */
  onDone: () => void;
  onHistory: () => void;
  onSignIn: () => void;
  onEdit: () => void;
};

type Action = { label: TermRef; onPress: () => void; send?: true };

/** The buttons under each state; only Try again sends, and only on its press. */
export function SendProblemActions(props: SendProblemActionsProps) {
  const { state, member, sending } = props;
  const okay: Action = { label: term('feedback.state.okay'), onPress: props.onDone };
  const history: Action = { label: term('feedback.sent.history'), onPress: props.onHistory };
  const tryAgain: Action = {
    label: term('feedback.state.tryAgain'),
    onPress: props.onTryAgain,
    send: true,
  };
  const later: Action = {
    label: term('feedback.state.saveForLater'),
    onPress: props.onSaveForLater,
  };
  const okayThenHistory = member ? [okay, history] : [okay];
  const actions: Record<Failed, Action[]> = {
    // A visitor has no history to wait in, so the press is offered again.
    offline: member ? okayThenHistory : [tryAgain, okay],
    retry: [tryAgain, later],
    limit: okayThenHistory,
    signedOut: [{ label: term('feedback.state.signIn'), onPress: props.onSignIn }],
    invalid: [{ label: term('feedback.review.edit'), onPress: props.onEdit }, later],
    personal: [{ label: term('feedback.review.edit'), onPress: props.onEdit }, later],
    off: okayThenHistory,
  };
  return (
    <>
      {actions[state].map((a, i) => (
        <Button
          key={a.label.k}
          variant={i === 0 ? 'primary' : 'ghost'}
          label={a.send && sending ? term('feedback.review.sending') : a.label}
          disabled={sending}
          accessibilityState={a.send ? { busy: sending } : undefined}
          onPress={a.onPress}
        />
      ))}
    </>
  );
}
