// The profile form with its saving and photo upload (K36): the sign-up step
// ("setup", with Skip) and the edit screen ("edit") use the same editor.
import {
  draftOf,
  skipProfileSetup,
  updateMyProfile,
  type MyProfile,
  type ProfileDraft,
  type ProfileErrors,
} from '@kv/actors';
import { ProfileForm } from '@kv/actors/native';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { getMedia, mediaUrl } from '@kv/media';
import { pickPhoto, uploadFromDevice } from '@kv/media/native';
import { Button, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { loadMyProfile, myProfile, profileEpoch, setMyProfile, useMyProfile } from './store';

type Props = {
  client: Client | null;
  mode: 'setup' | 'edit';
  /** Saved (both modes) or skipped (setup). */
  onDone?: () => void;
};

/** The link to a saved avatar, or null while unknown. */
function useSavedPhoto(client: Client | null, mediaId: string | null): string | null {
  const [url, setUrl] = useState<{ id: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!client || !mediaId) return;
    let live = true;
    void getMedia(client, mediaId).then((res) => {
      if (live) setUrl({ id: mediaId, url: res.ok ? mediaUrl(client, res.value, 'thumb') : null });
    });
    return () => {
      live = false;
    };
  }, [client, mediaId]);
  return url && url.id === mediaId ? url.url : null;
}

/** Reads the profile once if the store has none, then shows the form. */
export function ProfileEditor({ client, mode, onDone }: Props) {
  const profile = useMyProfile();
  const [loading, setLoading] = useState(profile === null && client !== null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = (c: Client) =>
    loadMyProfile(c).then((code) => {
      setLoading(false);
      setLoadError(code);
    });

  useEffect(() => {
    // Only the first open reads; later saves update the store directly.
    if (!client || myProfile() !== null) return;
    void loadMyProfile(client).then((code) => {
      setLoading(false);
      setLoadError(code);
    });
  }, [client]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (loading) return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  if (loadError && mode === 'edit') {
    return (
      <View className="gap-3">
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(loadError)}
        </Text>
        <Button
          label={term('app.error.retry')}
          onPress={() => {
            setLoading(true);
            setLoadError(null);
            void load(client);
          }}
        />
      </View>
    );
  }
  return <Editor client={client} mode={mode} onDone={onDone} initial={profile} />;
}

type EditorProps = Props & { client: Client; initial: MyProfile | null };

function Editor({ client, mode, onDone, initial }: EditorProps) {
  const [draft, setDraft] = useState<ProfileDraft>(() => draftOf(initial));
  const [base, setBase] = useState<MyProfile | null>(initial);
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [localPhoto, setLocalPhoto] = useState<{ id: string | null; uri: string } | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const savedPhoto = useSavedPhoto(client, localPhoto ? null : draft.avatarMediaId);

  async function choosePhoto() {
    setPhotoError(null);
    const picked = await pickPhoto('avatar');
    if (!picked.ok) return setPhotoError(picked.code);
    if (!picked.value) return;
    const uri = picked.value;
    setLocalPhoto({ id: null, uri });
    setPhotoBusy(true);
    const uploaded = await uploadFromDevice(client, uri, 'avatar');
    setPhotoBusy(false);
    if (!uploaded.ok) {
      setLocalPhoto(null);
      setPhotoError(uploaded.code);
      return;
    }
    setLocalPhoto({ id: uploaded.value, uri });
    setDraft((d) => ({ ...d, avatarMediaId: uploaded.value }));
  }

  function removePhoto() {
    setLocalPhoto(null);
    setPhotoError(null);
    setDraft((d) => ({ ...d, avatarMediaId: null }));
  }

  async function save() {
    setBusy(true);
    setFormError(null);
    setSaved(false);
    const epoch = profileEpoch();
    const res = await updateMyProfile(client, base, draft);
    // Signed out meanwhile: the next account's profile and step are its own.
    if (epoch !== profileEpoch()) return;
    setBusy(false);
    if (!res.ok) {
      const fields = res.params?.fields as ProfileErrors | undefined;
      setErrors(fields ?? {});
      if (!fields) setFormError(res.code);
      return;
    }
    setErrors({});
    setBase(res.value);
    setMyProfile(res.value);
    setSaved(true);
    onDone?.();
  }

  async function skip() {
    setBusy(true);
    setFormError(null);
    const epoch = profileEpoch();
    const res = await skipProfileSetup(client);
    if (epoch !== profileEpoch()) return;
    setBusy(false);
    if (res.ok) onDone?.();
    else setFormError(res.code);
  }

  return (
    <View className="gap-4">
      {saved && mode === 'edit' ? (
        <Text tone="primary" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {t('screens.profileEdit.saved')}
        </Text>
      ) : null}
      <ProfileForm
        draft={draft}
        onChange={(next) => {
          setDraft(next);
          setSaved(false);
        }}
        errors={errors}
        formError={formError}
        photoUri={localPhoto?.uri ?? savedPhoto}
        photoBusy={photoBusy}
        photoError={photoError}
        onPickPhoto={() => void choosePhoto()}
        onRemovePhoto={removePhoto}
        submitLabel={term(
          mode === 'setup' ? 'screens.gate.profile.save' : 'screens.profileEdit.save',
        )}
        onSubmit={() => void save()}
        busy={busy}
        secondaryLabel={mode === 'setup' ? term('screens.gate.profile.skip') : undefined}
        onSecondary={mode === 'setup' ? () => void skip() : undefined}
      />
    </View>
  );
}
