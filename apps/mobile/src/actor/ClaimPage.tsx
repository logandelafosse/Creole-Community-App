// Claim a page (K81): the member says how they are connected to it and may
// add photos as proof. Only moderators and the member see them. The member's
// latest claim shows its state, and a rejected claim its note; they may try again.
import {
  CLAIM_LIMITS,
  getActor,
  getMyClaim,
  submitClaim,
  type Actor,
  type ClaimErrors,
  type MyClaim,
} from '@kv/actors';
import type { Client, Result } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { pickPhoto, uploadFromDevice } from '@kv/media/native';
import { Button, Card, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, View } from 'react-native';

type Props = { client: Client | null; pageId: string };

type Loaded = { page: Actor; claim: MyClaim | null };

/**
 * Uploads each photo for a claim that `done` doesn't hold yet, in order, and
 * records its id there, so a retry after a failure uploads nothing twice.
 * The first failure stops.
 */
async function uploadAll(
  client: Client,
  uris: string[],
  done: Map<string, string>,
): Promise<Result<string[]>> {
  for (const uri of uris) {
    if (done.has(uri)) continue;
    const res = await uploadFromDevice(client, uri, 'claim');
    if (!res.ok) return res;
    done.set(uri, res.value);
  }
  return { ok: true, value: uris.flatMap((uri) => done.get(uri) ?? []) };
}

function ClaimStatus({ claim }: { claim: MyClaim }) {
  return (
    <Card className="gap-2 p-4">
      <Text variant="label" accessibilityRole="header">
        {t(`screens.claim.state.${claim.state}`)}
      </Text>
      {claim.state === 'rejected' && claim.note ? (
        <>
          <Text tone="muted">{t('screens.claim.noteFromModerator')}</Text>
          <Text>{claim.note}</Text>
        </>
      ) : null}
    </Card>
  );
}

export function ClaimPage({ client, pageId }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [proof, setProof] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [errors, setErrors] = useState<ClaimErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Photos already uploaded, by their local uri.
  const uploaded = useRef(new Map<string, string>());

  useEffect(() => {
    if (!client) return;
    let live = true;
    void Promise.all([getActor(client, pageId), getMyClaim(client, pageId)]).then(
      ([page, claim]) => {
        if (!live) return;
        if (!page.ok || page.value.kind !== 'page') {
          return setLoadError(page.ok ? 'not_found' : page.code);
        }
        if (!claim.ok) return setLoadError(claim.code);
        setLoaded({ page: page.value, claim: claim.value });
      },
    );
    return () => {
      live = false;
    };
  }, [client, pageId, attempt]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (loadError) {
    return (
      <ErrorState
        title={errorText(loadError)}
        retryLabel={term('app.error.retry')}
        onRetry={() => {
          setLoadError(null);
          setAttempt((a) => a + 1);
        }}
      />
    );
  }
  if (!loaded) return <ActivityIndicator accessibilityLabel={t('app.loading')} />;

  const { page, claim } = loaded;
  const name = page.name ?? '';
  const canClaim = !page.claimed && (claim === null || claim.state === 'rejected');

  const addPhoto = async () => {
    const picked = await pickPhoto('claim');
    if (!picked.ok) return setFormError(picked.code);
    const uri = picked.value;
    if (uri) setPhotos((list) => (list.length >= CLAIM_LIMITS.photos ? list : [...list, uri]));
  };

  const send = async () => {
    setBusy(true);
    setFormError(null);
    setErrors({});
    const ids = await uploadAll(client, photos, uploaded.current);
    const res = ids.ok ? await submitClaim(client, page.id, proof, ids.value) : ids;
    setBusy(false);
    if (!res.ok) {
      const fields = res.params?.fields as ClaimErrors | undefined;
      if (fields) setErrors(fields);
      else setFormError(res.code);
      return;
    }
    setProof('');
    setPhotos([]);
    uploaded.current.clear();
    setLoaded({ page, claim: { id: res.value, state: 'pending', note: null } });
  };

  return (
    <View className="gap-4">
      <Text variant="heading">{name}</Text>
      {claim ? <ClaimStatus claim={claim} /> : null}
      {page.claimed && claim?.state !== 'approved' ? (
        <Text tone="muted">{t('screens.claim.managed')}</Text>
      ) : null}
      {canClaim ? (
        <View className="gap-4">
          <Text>{t('screens.claim.intro', { name })}</Text>
          <Input
            testID="claim-proof"
            label={term('screens.claim.proof')}
            value={proof}
            onChangeText={setProof}
            multiline
            editable={!busy}
            maxLength={CLAIM_LIMITS.proof + 200}
            error={errors.proof ? term(`screens.claim.errors.${errors.proof}`) : undefined}
          />
          <Text tone="muted">
            {t('screens.claim.photoCount', { count: photos.length, max: CLAIM_LIMITS.photos })}
          </Text>
          <View className="flex-row flex-wrap gap-3">
            {photos.map((uri, i) => (
              <View key={uri} className="w-32 gap-1">
                <Image
                  source={{ uri }}
                  accessible
                  accessibilityLabel={t('screens.claim.photo', { n: i + 1 })}
                  accessibilityIgnoresInvertColors
                  className="aspect-square w-full rounded-row bg-muted dark:bg-muted-dark"
                />
                <Button
                  variant="ghost"
                  label={term('screens.claim.remove')}
                  accessibilityLabel={t('screens.claim.removePhoto', { n: i + 1 })}
                  disabled={busy}
                  onPress={() => setPhotos((list) => list.filter((_, j) => j !== i))}
                />
              </View>
            ))}
          </View>
          {photos.length < CLAIM_LIMITS.photos ? (
            <Button
              testID="claim-add-photo"
              variant="secondary"
              label={term('screens.claim.addPhoto')}
              disabled={busy}
              onPress={() => void addPhoto()}
            />
          ) : null}
          {errors.photos ? (
            <Text tone="destructive">{t('screens.claim.errors.too_many_photos')}</Text>
          ) : null}
          {formError ? (
            <Text tone="destructive" accessibilityRole="alert">
              {errorText(formError)}
            </Text>
          ) : null}
          <Button
            testID="claim-send"
            label={term(busy ? 'screens.claim.sending' : 'screens.claim.send')}
            disabled={busy}
            onPress={() => void send()}
          />
        </View>
      ) : null}
    </View>
  );
}
