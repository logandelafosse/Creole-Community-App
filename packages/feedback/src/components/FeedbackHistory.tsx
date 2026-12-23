import { formatDate, shownLabel, t, term } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { Button, Card, EmptyState, Sheet, Text } from '@kv/ui/native';
import { Fragment, useState } from 'react';
import { View } from 'react-native';

import type { FeedbackItem, SentItem, WaitingItem } from '../item';
import { FeedbackLayout, FeedbackTop } from './FeedbackLayout';

export type FeedbackHistoryProps = {
  /** Waiting items, then sent ones (the store's order); null while read. */
  items: FeedbackItem[] | null;
  /** Opens Review for the item; the send happens only there, on its press. */
  onSendNow: (item: WaitingItem) => void;
  onEdit: (item: WaitingItem) => void;
  /** Called once the member said yes to the question. */
  onDelete: (item: WaitingItem) => void;
  onNew: () => void;
  onBack: () => void;
};

const day = (iso: string) => formatDate(new Date(iso), 'monthDay');

/**
 * "Your feedback" (US-FB-12): what waits to be sent, with its text, and what
 * was sent, with only its reference. Nothing here sends.
 */
export function FeedbackHistory({
  items,
  onSendNow,
  onEdit,
  onDelete,
  onNew,
  onBack,
}: FeedbackHistoryProps) {
  const [asking, setAsking] = useState<WaitingItem | null>(null);
  const waiting = (items ?? []).filter((i): i is WaitingItem => i.state === 'waiting');
  const sent = (items ?? []).filter((i): i is SentItem => i.state === 'sent');
  const empty = items !== null && items.length === 0;
  const newButton = (
    <Button variant="secondary" label={term('feedback.history.new')} onPress={onNew} />
  );

  return (
    <FeedbackLayout
      top={<FeedbackTop title={term('feedback.history.title')} onBack={onBack} />}
      footer={empty || items === null ? undefined : newButton}
    >
      {empty ? (
        <EmptyState
          title={term('feedback.history.emptyTitle')}
          body={term('feedback.history.emptyBody')}
          action={{ label: term('feedback.history.new'), onPress: onNew }}
        />
      ) : null}
      {waiting.length > 0 ? (
        <View className="gap-2.5">
          <Text
            variant="title"
            accessibilityRole="header"
            accessibilityLabel={shownLabel(term('feedback.history.waiting'))}
          >
            <Term k="feedback.history.waiting" />
          </Text>
          {waiting.map((item) => (
            <Card key={item.id} testID="feedback-waiting" className="gap-2.5">
              {/* a11y-allow-line-cut: the whole text is one tap away, under Edit. */}
              <Text numberOfLines={2}>{item.text}</Text>
              <Text variant="caption" tone="muted">
                <Term
                  k={
                    item.savedWhy === 'offline'
                      ? 'feedback.history.savedOffline'
                      : 'feedback.history.saved'
                  }
                  params={{ date: day(item.savedAt) }}
                />
              </Text>
              <View className="flex-row flex-wrap gap-2">
                <Button
                  testID="feedback-send-now"
                  label={term('feedback.history.sendNow')}
                  onPress={() => onSendNow(item)}
                  className="min-h-11 grow basis-24 px-3"
                />
                <Button
                  variant="muted"
                  label={term('feedback.review.edit')}
                  onPress={() => onEdit(item)}
                  className="min-h-11 grow basis-20 px-3"
                />
                <Button
                  variant="destructive"
                  label={term('feedback.history.delete')}
                  onPress={() => setAsking(item)}
                  className="min-h-11 grow basis-20 px-3"
                />
              </View>
            </Card>
          ))}
        </View>
      ) : null}
      {sent.length > 0 ? (
        <View testID="feedback-sent" className="gap-2.5">
          <Text
            variant="title"
            accessibilityRole="header"
            accessibilityLabel={shownLabel(term('feedback.history.sent'))}
          >
            <Term k="feedback.history.sent" />
          </Text>
          <Card className="gap-0 py-1">
            {sent.map((item, i) => (
              <Fragment key={item.id}>
                {i > 0 ? <View className="bg-muted dark:bg-muted-dark h-px" /> : null}
                <View className="min-h-16 justify-center gap-0.5 py-2.5">
                  <Text variant="label">
                    {item.area
                      ? t('feedback.history.kindArea', {
                          kind: t(`feedback.kinds.${item.kind}`),
                          area: t(`feedback.areas.${item.area}`),
                        })
                      : t(`feedback.kinds.${item.kind}`)}
                  </Text>
                  <Text variant="caption" tone="muted">
                    <Term
                      k="feedback.history.sentLine"
                      params={{ date: day(item.sentAt), reference: item.reference }}
                    />
                  </Text>
                </View>
              </Fragment>
            ))}
          </Card>
        </View>
      ) : null}
      {items !== null ? (
        <Text variant="caption" tone="muted" className="mx-1">
          <Term k="feedback.history.kept" />
        </Text>
      ) : null}
      <Sheet
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
        title={term('feedback.history.deleteTitle')}
        description={term('feedback.history.deleteBody')}
      >
        <Button
          variant="destructive"
          label={term('feedback.history.delete')}
          onPress={() => {
            const item = asking;
            setAsking(null);
            if (item) onDelete(item);
          }}
        />
        <Button
          variant="ghost"
          label={term('feedback.write.keep')}
          onPress={() => setAsking(null)}
        />
      </Sheet>
    </FeedbackLayout>
  );
}
