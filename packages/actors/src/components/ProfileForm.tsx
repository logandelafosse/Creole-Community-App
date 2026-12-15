// The member profile form (K36), shared by the sign-up step and the edit
// screen. It only edits a draft; the screen saves it. Photos come from the
// app (actors may not use media), as an address to show and two callbacks.
import { errorText, shownLabel, t, term, type Shown } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { Avatar, Button, Input, Text } from '@kv/ui/native';
import { Pressable, View } from 'react-native';

import { KV_LEVELS, type KvLevel } from '../levels';
import {
  PROFILE_LIMITS,
  SPOKEN_LANGUAGES,
  type ProfileDraft,
  type ProfileErrors,
  type ProfileField,
} from '../profile';

export type ProfileFormProps = {
  draft: ProfileDraft;
  onChange: (draft: ProfileDraft) => void;
  /** Field errors from validateProfile, shown under each field. */
  errors?: ProfileErrors;
  /** An error code for the whole form, such as `network`. */
  formError?: string | null;
  /** The photo to show: a local file just picked, or the saved avatar's link. */
  photoUri?: string | null;
  photoBusy?: boolean;
  photoError?: string | null;
  onPickPhoto: () => void;
  onRemovePhoto: () => void;
  submitLabel: Shown;
  onSubmit: () => void;
  busy?: boolean;
  /** A second action under the main one, such as "Skip for now". */
  secondaryLabel?: Shown;
  onSecondary?: () => void;
};

const MAX: Record<Exclude<ProfileField, 'languages'>, number> = {
  displayName: PROFILE_LIMITS.name,
  bio: PROFILE_LIMITS.bio,
  place: PROFILE_LIMITS.place,
};

function fieldError(errors: ProfileErrors | undefined, field: Exclude<ProfileField, 'languages'>) {
  const code = errors?.[field];
  if (!code) return undefined;
  return code === 'required'
    ? term('profile.fieldErrors.required')
    : term('profile.fieldErrors.too_long', { max: MAX[field] });
}

const levelKey = (level: KvLevel | null) =>
  level ? (`profile.levels.${level}` as const) : ('profile.levelNone' as const);

const chip = (selected: boolean) =>
  'min-h-11 min-w-11 flex-row items-center rounded-full border px-4 py-2 ' +
  (selected
    ? 'border-primary bg-muted dark:border-primary-dark dark:bg-muted-dark'
    : 'border-border bg-background dark:border-border-dark dark:bg-background-dark');

export function ProfileForm({
  draft,
  onChange,
  errors,
  formError,
  photoUri,
  photoBusy = false,
  photoError,
  onPickPhoto,
  onRemovePhoto,
  submitLabel,
  onSubmit,
  busy = false,
  secondaryLabel,
  onSecondary,
}: ProfileFormProps) {
  const set = <K extends keyof ProfileDraft>(key: K, value: ProfileDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const toggleLanguage = (code: string) =>
    set(
      'languages',
      draft.languages.includes(code)
        ? draft.languages.filter((l) => l !== code)
        : [...draft.languages, code],
    );
  const hasPhoto = Boolean(photoUri) || draft.avatarMediaId !== null;
  const levels: (KvLevel | null)[] = [...KV_LEVELS, null];

  return (
    <View className="gap-5">
      <View className="flex-row flex-wrap items-center gap-3">
        {photoUri || draft.displayName.trim() ? (
          <Avatar
            name={draft.displayName.trim() || t('profile.photo')}
            uri={photoUri ?? undefined}
            size="lg"
          />
        ) : null}
        <View className="flex-1 gap-2" style={{ minWidth: 180 }}>
          <Button
            testID="profile-photo"
            variant="secondary"
            label={term(hasPhoto ? 'profile.changePhoto' : 'profile.addPhoto')}
            disabled={photoBusy || busy}
            onPress={onPickPhoto}
          />
          {hasPhoto ? (
            <Button
              variant="ghost"
              label={term('profile.removePhoto')}
              disabled={photoBusy || busy}
              onPress={onRemovePhoto}
            />
          ) : null}
        </View>
      </View>
      {photoBusy ? (
        <Text tone="muted" accessibilityLiveRegion="polite">
          <Term k="profile.uploading" />
        </Text>
      ) : null}
      {photoError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(photoError)}
        </Text>
      ) : null}

      <Input
        testID="profile-name"
        label={term('profile.name')}
        value={draft.displayName}
        onChangeText={(v) => set('displayName', v)}
        error={fieldError(errors, 'displayName')}
        autoComplete="name"
        textContentType="name"
      />
      <Input
        testID="profile-bio"
        label={term('profile.bio')}
        value={draft.bio}
        onChangeText={(v) => set('bio', v)}
        error={fieldError(errors, 'bio')}
        multiline
        textAlignVertical="top"
        className="min-h-24"
      />
      <Input
        testID="profile-place"
        label={term('profile.place')}
        value={draft.place}
        onChangeText={(v) => set('place', v)}
        error={fieldError(errors, 'place')}
      />

      <View className="gap-2">
        <Text variant="label">
          <Term k="profile.languages" />
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {SPOKEN_LANGUAGES.map((code) => {
            const selected = draft.languages.includes(code);
            return (
              <Pressable
                key={code}
                testID={`profile-language-${code}`}
                accessibilityRole="checkbox"
                accessibilityLabel={shownLabel(term(`profile.spoken.${code}`))}
                accessibilityState={{ checked: selected }}
                onPress={() => toggleLanguage(code)}
                className={chip(selected)}
              >
                <Term
                  k={`profile.spoken.${code}`}
                  className="text-foreground dark:text-foreground-dark text-base"
                />
              </Pressable>
            );
          })}
        </View>
      </View>

      <View
        className="gap-2"
        accessibilityRole="radiogroup"
        accessibilityLabel={t('profile.level')}
      >
        <Text variant="label">
          <Term k="profile.level" />
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {levels.map((level) => {
            const selected = draft.kvLevel === level;
            const k = levelKey(level);
            return (
              <Pressable
                key={level ?? 'none'}
                testID={`profile-level-${level ?? 'none'}`}
                accessibilityRole="radio"
                accessibilityLabel={shownLabel(term(k))}
                accessibilityState={{ checked: selected }}
                onPress={() => set('kvLevel', level)}
                className={chip(selected)}
              >
                <Term k={k} className="text-foreground dark:text-foreground-dark text-base" />
              </Pressable>
            );
          })}
        </View>
      </View>

      {formError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(formError)}
        </Text>
      ) : null}
      <View className="gap-2">
        <Button
          testID="profile-save"
          label={submitLabel}
          disabled={busy || photoBusy}
          onPress={onSubmit}
        />
        {secondaryLabel && onSecondary ? (
          <Button
            testID="profile-skip"
            variant="ghost"
            label={secondaryLabel}
            disabled={busy}
            onPress={onSecondary}
          />
        ) : null}
      </View>
    </View>
  );
}
