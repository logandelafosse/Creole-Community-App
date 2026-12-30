// A group's photo on Manage group, for its owner and organizers: add, change
// or remove it. Like the other steps there it takes effect at once: a picked
// photo goes up through media (purpose 'group') and is then set in one call.
// Removing asks first. A step that fails keeps the photo there was. The screen
// holds which photo the group has: this tells it what was set, or that no
// answer came. Leaving the screen doesn't stop an upload: the photo is still
// set. After a sign-out or a switch of account the server refuses it, as it
// isn't the new account's upload.
import { setGroupPhoto, type GroupView } from '@kv/groups';
import { isLostAnswer, type Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { pickPhoto, uploadFromDevice } from '@kv/media/native';
import { Avatar, Button, Sheet, Text } from '@kv/ui/native';
import { useRef, useState } from 'react';
import { View } from 'react-native';

import { groupsChanged } from './changed';

import { useAvatarUrls } from '@/media/avatars';

type Props = {
  client: Client;
  group: GroupView;
  /** The group has this photo now, or none. */
  onSet: (photoId: string | null) => void;
  /** No answer came: it may have the new photo or the old one. */
  onUnsure: () => void;
};

export function GroupPhoto({ client, group, onSet, onUnsure }: Props) {
  // The file of a photo set here, shown while its link is looked up.
  const [local, setLocal] = useState<{ id: string; uri: string } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set before the call, before busy disables the buttons, so a second quick
  // press sends nothing more.
  const working = useRef(false);
  const id = group.photoMediaId;
  const saved = useAvatarUrls(client, [id]);
  const uri = picked ?? (id && local?.id === id ? local.uri : id ? saved(id) : null);

  async function run(step: () => Promise<string | null>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    const code = await step();
    working.current = false;
    setBusy(false);
    setPicked(null);
    setError(code);
  }

  async function save(photoId: string | null): Promise<string | null> {
    const res = await setGroupPhoto(client, group.id, photoId);
    if (res.ok) onSet(photoId);
    else if (isLostAnswer(res.code)) onUnsure();
    else return res.code;
    groupsChanged();
    return res.ok ? null : res.code;
  }

  const choose = () =>
    run(async () => {
      const photo = await pickPhoto('group');
      if (!photo.ok) return photo.code;
      if (!photo.value) return null;
      setPicked(photo.value);
      const uploaded = await uploadFromDevice(client, photo.value, 'group');
      if (!uploaded.ok) return uploaded.code;
      setLocal({ id: uploaded.value, uri: photo.value });
      return save(uploaded.value);
    });

  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap items-center gap-3">
        <Avatar name={group.name} uri={uri ?? undefined} size="lg" />
        <View className="flex-1 gap-2" style={{ minWidth: 180 }}>
          <Button
            testID="manage-photo"
            variant="secondary"
            label={term(id ? 'profile.changePhoto' : 'profile.addPhoto')}
            disabled={busy}
            onPress={() => void choose()}
          />
          {id ? (
            <Button
              testID="manage-photo-remove"
              variant="ghost"
              label={term('profile.removePhoto')}
              disabled={busy}
              onPress={() => setAsking(true)}
            />
          ) : null}
        </View>
      </View>
      {picked ? (
        <Text tone="muted" accessibilityLiveRegion="polite">
          {t('profile.uploading')}
        </Text>
      ) : null}
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
      <Sheet
        open={asking}
        onOpenChange={setAsking}
        title={term('screens.groupManage.removePhotoTitle', { group: group.name })}
        description={term('screens.groupManage.removePhotoBody')}
      >
        <Button
          testID="manage-photo-remove-confirm"
          variant="destructive"
          label={term('profile.removePhoto')}
          onPress={() => {
            setAsking(false);
            void run(() => save(null));
          }}
        />
        <Button
          variant="ghost"
          label={term('screens.group.cancel')}
          onPress={() => setAsking(false)}
        />
      </Sheet>
    </View>
  );
}
