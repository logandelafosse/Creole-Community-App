// A group's photo on Manage group, for its owner and organizers: add, change
// or remove it. Like the other steps there it takes effect at once: a picked
// photo goes up through media (purpose 'group') and is then set in one call.
// Removing asks first. A step that fails keeps the photo there was. After a
// change, or a call with no answer, the screen and the groups lists read again,
// so what the server says always wins. Leaving the screen doesn't stop an
// upload: the photo is still set. After a sign-out or a switch of account the
// server refuses it, as it isn't the new account's upload.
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
  /** The newest read of the group. */
  group: GroupView;
  /** Read the group again; a read already under way must not land after it. */
  reload: () => void;
};

/** A photo set here: its id (null: removed), its file on this device, and the read it changed. */
type Changed = { id: string | null; uri: string | null; seen: GroupView };

export function GroupPhoto({ client, group, reload }: Props) {
  const [changed, setChanged] = useState<Changed | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set before the call, before busy disables the buttons, so a second quick
  // press sends nothing more.
  const working = useRef(false);
  // Only until the group is read again: then what it says wins.
  const id = changed?.seen === group ? changed.id : group.photoMediaId;
  const saved = useAvatarUrls(client, [id]);
  const file = changed?.id === id ? changed?.uri : null;
  const uri = picked ?? file ?? (id ? saved(id) : null);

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

  async function save(photoId: string | null, local: string | null): Promise<string | null> {
    const res = await setGroupPhoto(client, group.id, photoId);
    if (res.ok) setChanged({ id: photoId, uri: local, seen: group });
    // With no answer the photo may be set all the same.
    if (res.ok || isLostAnswer(res.code)) {
      groupsChanged();
      reload();
    }
    return res.ok ? null : res.code;
  }

  const choose = () =>
    run(async () => {
      const photo = await pickPhoto('group');
      if (!photo.ok) return photo.code;
      if (!photo.value) return null;
      setPicked(photo.value);
      const uploaded = await uploadFromDevice(client, photo.value, 'group');
      return uploaded.ok ? save(uploaded.value, photo.value) : uploaded.code;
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
            void run(() => save(null, null));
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
