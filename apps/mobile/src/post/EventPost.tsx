// An event by its own id (a share link's /event/<id>, K83): finds the
// event's announcing post and shows that post's screen, which shows the event.
import { useEvent } from '@kv/events';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { EmptyState, ErrorState } from '@kv/ui/native';
import type { ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Header, PostDetail } from './PostDetail';

type Props = {
  client: Client;
  eventId: string;
  onBack: () => void;
  onOpenAuthor: (actorId: string) => void;
  onEditEvent?: (eventId: string) => void;
};

// Until the post's screen shows, this screen draws its own top bar with Back.
function Frame({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <Header onBack={onBack} subject="event" />
      <View className="flex-1 justify-center">{children}</View>
    </SafeAreaView>
  );
}

function Find({ client, eventId, onBack, onOpenAuthor, onEditEvent }: Props) {
  const ev = useEvent(client, eventId);
  if (ev.load.kind === 'ready') {
    return (
      <PostDetail
        client={client}
        postId={ev.load.event.postId}
        onBack={onBack}
        onDeleted={onBack}
        onOpenAuthor={onOpenAuthor}
        onEditEvent={onEditEvent}
      />
    );
  }
  return (
    <Frame onBack={onBack}>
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
    </Frame>
  );
}

export function EventPost({ client, ...props }: Omit<Props, 'client'> & { client: Client | null }) {
  return client ? (
    <Find client={client} {...props} />
  ) : (
    <Frame onBack={props.onBack}>
      <EmptyState title={errorText('unavailable')} />
    </Frame>
  );
}
