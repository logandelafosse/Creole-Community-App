// A resource's screen (K79): its picture, type, title and description, and
// Open resource, which opens the link in the phone's own browser.
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Badge, Button, Card, ErrorState, ScreenTop, Text } from '@kv/ui/native';
import { ActivityIndicator, ScrollView, View } from 'react-native';

import { useResource } from '../index';
import { languageLabel, ResourceImage, typeLabel, useOpenLink } from './ResourceParts';

export type ResourceDetailProps = {
  client: Client | null;
  resourceId: string;
  onBack: () => void;
};

function Detail({ client, resourceId }: { client: Client; resourceId: string }) {
  const { resource, error, retry } = useResource(client, resourceId);
  const link = useOpenLink();
  if (error) {
    return (
      <ErrorState title={errorText(error)} retryLabel={term('app.error.retry')} onRetry={retry} />
    );
  }
  if (!resource) {
    return <ActivityIndicator className="py-10" accessibilityLabel={t('app.loading')} />;
  }
  return (
    <Card testID="resource-detail" className="mx-3">
      <ResourceImage resource={resource} wide />
      {resource.type || resource.languages.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {resource.type ? <Badge label={typeLabel(resource.type)} /> : null}
          {resource.languages.map((code) => (
            <Badge key={code} label={languageLabel(code)} />
          ))}
        </View>
      ) : null}
      <Text variant="heading" accessibilityRole="header">
        {resource.title}
      </Text>
      {resource.description ? <Text>{resource.description}</Text> : null}
      <Button
        label={term('screens.library.open')}
        accessibilityHint={t('screens.library.openHint')}
        onPress={() => void link.open(resource.url)}
        className="self-start"
      />
      {link.error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(link.error)}
        </Text>
      ) : null}
    </Card>
  );
}

export function ResourceDetail({ client, resourceId, onBack }: ResourceDetailProps) {
  return (
    <ScrollView contentContainerClassName="gap-3 pb-6 pt-2">
      <ScreenTop
        title={term('screens.library.title')}
        onBack={onBack}
        backLabel={term('screens.library.back')}
      />
      {client ? (
        <Detail client={client} resourceId={resourceId} />
      ) : (
        <ErrorState
          title={errorText('unavailable')}
          retryLabel={term('screens.library.back')}
          onRetry={onBack}
        />
      )}
    </ScrollView>
  );
}
