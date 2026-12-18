// An event by its own id (a share link's /event/<id>, K83): finds the
// event's announcing post and shows that post's screen, which shows the event.
import { useEvent } from '@kv/events';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { EmptyState, ErrorState } from '@kv/ui/native';
import { ActivityIndicator, View } from 'react-native';

import { PostDetail } from './PostDetail';

type Props = {
  client: Client;
  eventId: string;
  onBack: () => void;
  onOpenAuthor: (actorId: string) => void;
};

function Find({ client, eventId, onBack, onOpenAuthor }: Props) {
  const ev = useEvent(client, eventId);
  if (ev.load.kind === 'ready') {
    return (
      <PostDetail
        client={client}
        postId={ev.load.event.postId}
        onBack={onBack}
        onDeleted={onBack}
        onOpenAuthor={onOpenAuthor}
      />
    );
  }
  return (
    <View className="flex-1 justify-center bg-background dark:bg-background-dark">
      {ev.load.kind === 'loading' ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : ev.load.kind === 'error' ? (
        <ErrorState
          title={errorText(ev.load.code)}
          retryLabel={term('app.error.retry')}
          onRetry={ev.retry}
        />
      ) : (
        <EmptyState
          title={term('screens.event.goneTitle')}
          body={term('screens.event.goneBody')}
          action={{ label: term('screens.post.back'), onPress: onBack }}
        />
      )}
    </View>
  );
}

export function EventPost({ client, ...props }: Omit<Props, 'client'> & { client: Client | null }) {
  return client ? (
    <Find client={client} {...props} />
  ) : (
    <EmptyState title={errorText('unavailable')} />
  );
}
