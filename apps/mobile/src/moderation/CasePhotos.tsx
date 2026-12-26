// The photos a moderation case names (0112), each covered until the person who decides
// the case asks to see it. A post's come through short-lived links, a profile's from the
// public bucket. One that was deleted says so.
import type { Client } from '@kv/kernel';
import { t, term } from '@kv/localization';
import { CoveredPhoto } from '@kv/ui/native';
import { View } from 'react-native';

import { useMediaUrls, usePhotoShapes } from '@/media/avatars';
import { usePostPhotoUrls } from '@/media/postPhotos';

export function CasePhotos({ client, ids }: { client: Client | null; ids: readonly string[] }) {
  const postPhoto = usePostPhotoUrls(client, ids, 'feed');
  const publicPhoto = useMediaUrls(client, ids, 'feed');
  const shapeOf = usePhotoShapes(client, ids);
  return (
    <View className="gap-3">
      {ids.map((id, i) => (
        <CoveredPhoto
          key={id}
          uri={postPhoto(id) ?? publicPhoto(id)}
          shape={shapeOf(id)}
          label={t('moderation.case.photo', { n: i + 1, total: ids.length })}
          showLabel={term('moderation.case.showPhoto', { n: i + 1, total: ids.length })}
          missing={term('moderation.case.photoMissing')}
        />
      ))}
    </View>
  );
}
