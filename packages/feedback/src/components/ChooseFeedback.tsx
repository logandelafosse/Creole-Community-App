import Ionicons from '@expo/vector-icons/Ionicons';
import { t, term, type TKey } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { color, softShadow } from '@kv/ui';
import { decorative, Text, useColorScheme } from '@kv/ui/native';
import { Pressable, View } from 'react-native';

import type { Kind } from '../item';
import { FeedbackLayout, FeedbackTop } from './FeedbackLayout';
import { SendProblemAlert } from './SendProblem';

export type ChooseFeedbackProps = {
  onChoose: (kind: Kind) => void;
  onBack: () => void;
  /**
   * At the daily limit (US-FB-10): feedback sent today, from the server. Both
   * types are off until tomorrow; items already waiting stay saved.
   */
  limit?: number | null;
};

const KINDS: { kind: Kind; line: TKey; icon: 'bug-outline' | 'bulb-outline' }[] = [
  { kind: 'problem', line: 'feedback.choose.problemLine', icon: 'bug-outline' },
  { kind: 'idea', line: 'feedback.choose.ideaLine', icon: 'bulb-outline' },
];

/**
 * "Help and feedback" (US-FB-02): a problem or an idea. Content about a post,
 * message or member goes to Report, which this screen only names.
 */
export function ChooseFeedback({ onChoose, onBack, limit = null }: ChooseFeedbackProps) {
  const scheme = useColorScheme();
  const off = limit !== null;
  return (
    <FeedbackLayout top={<FeedbackTop title={term('feedback.title')} onBack={onBack} />}>
      {off ? (
        <SendProblemAlert state="limit" member used={limit} alertRef={null} />
      ) : (
        <Text variant="display" accessibilityRole="header" className="mb-2">
          <Term k="feedback.choose.heading" />
        </Text>
      )}
      {KINDS.map(({ kind, line, icon }) => {
        return (
          <Pressable
            key={kind}
            testID={`feedback-kind-${kind}`}
            accessibilityRole="button"
            accessibilityLabel={`${t(`feedback.kinds.${kind}`)}, ${t(off ? 'feedback.choose.tomorrow' : line)}`}
            accessibilityState={{ disabled: off }}
            aria-disabled={off}
            disabled={off}
            onPress={() => onChoose(kind)}
            className={
              off
                ? 'rounded-card bg-muted dark:bg-muted-dark min-h-11 w-full flex-row items-center gap-3.5 px-4 py-4'
                : 'rounded-card bg-card dark:bg-card-dark min-h-11 w-full flex-row items-center gap-3.5 px-4 py-4 active:scale-[0.97]'
            }
            style={off ? undefined : softShadow}
          >
            <View
              className={
                kind === 'problem'
                  ? 'bg-info-soft dark:bg-info-soft-dark h-12 w-12 items-center justify-center rounded-full'
                  : 'bg-accent-soft dark:bg-accent-soft-dark h-12 w-12 items-center justify-center rounded-full'
              }
            >
              <Ionicons
                name={icon}
                size={26}
                color={color(kind === 'problem' ? 'info-ink' : 'foreground', scheme)}
              />
            </View>
            <View className="flex-1 gap-0.5">
              <Text variant="title">
                <Term k={`feedback.kinds.${kind}`} />
              </Text>
              <Text variant="caption" tone="muted">
                <Term k={off ? 'feedback.choose.tomorrow' : line} />
              </Text>
            </View>
            {off ? null : (
              <Ionicons
                name="chevron-forward"
                size={20}
                color={color('muted-foreground', scheme)}
              />
            )}
          </Pressable>
        );
      })}
      {off ? null : (
        <>
          <View className="rounded-row bg-muted dark:bg-muted-dark mt-1 flex-row gap-3 p-4">
            <Ionicons
              name="flag-outline"
              size={22}
              color={color('foreground', scheme)}
              {...decorative}
            />
            <View className="flex-1 gap-1">
              <Text variant="label">
                <Term k="feedback.choose.reportTitle" />
              </Text>
              <Text variant="caption" tone="muted">
                <Term k="feedback.choose.reportBody" />
              </Text>
            </View>
          </View>
          <Text variant="caption" tone="muted" className="mx-1 mt-1">
            <Term k="feedback.choose.public" />
          </Text>
          <Text variant="caption" tone="muted" className="mx-1">
            <Term k="feedback.choose.security" />
          </Text>
        </>
      )}
    </FeedbackLayout>
  );
}
