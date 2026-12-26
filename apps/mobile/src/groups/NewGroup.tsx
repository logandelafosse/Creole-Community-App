// Start a group (K56). Asks the server first whether I may: when not, shows
// why in plain words instead of the form. The form checks the fields with
// validateGroup, uploads a picked photo at once through media (purpose
// 'group', as the profile photo does), then makes one call: createGroup. A
// private group is joined by asking, so Private turns "Anyone can join" off.
import {
  canCreateGroup,
  createGroup,
  createRefusal,
  GROUP_LIMITS,
  validateGroup,
  type CreateRefusal,
  type GroupErrors,
  type JoinPolicy,
  type Visibility,
} from '@kv/groups';
import { isLostAnswer, type Client } from '@kv/kernel';
import { useSendKey } from '@kv/kernel/native';
import { errorText, shownLabel, t, term, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { pickPhoto, uploadFromDevice } from '@kv/media/native';
import {
  Avatar,
  Button,
  Chip,
  ErrorState,
  FormScroll,
  Input,
  Text,
  ScreenTop,
} from '@kv/ui/native';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

type Props = {
  client: Client | null;
  /** Made: the new group's id; `open` is false once the screen closed. */
  onCreated: (groupId: string, open: boolean) => void;
  /** No answer came and the screen is closed: the group may be there. */
  onUnsure: () => void;
  onCancel: () => void;
};

/** Whether I may start a group: still asking, a failed ask, why not, or yes. */
type Check =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'refused'; refusal: CreateRefusal }
  | { kind: 'allowed' };

const VISIBILITY_KEYS = {
  public: 'screens.groupNew.public',
  private: 'screens.groupNew.private',
} as const;
const JOIN_POLICY_KEYS = {
  open: 'screens.groupNew.open',
  approval: 'screens.groupNew.approval',
} as const;

function messages(errors: GroupErrors): { name?: TermRef; description?: TermRef } {
  return {
    name:
      errors.name === 'empty'
        ? term('screens.groupNew.errors.nameEmpty')
        : errors.name
          ? term('screens.groupNew.errors.nameTooLong', { max: GROUP_LIMITS.name })
          : undefined,
    description: errors.description
      ? term('screens.groupNew.errors.descriptionTooLong', { max: GROUP_LIMITS.description })
      : undefined,
  };
}

function Choices({ label, children }: { label: TermRef; children: ReactNode }) {
  return (
    <View className="gap-2" accessibilityRole="radiogroup" accessibilityLabel={shownLabel(label)}>
      <Text variant="title" accessibilityRole="header">
        <ShownText value={label} />
      </Text>
      <View className="flex-row flex-wrap gap-2">{children}</View>
    </View>
  );
}

function Form({
  client,
  onCreated,
  onUnsure,
}: Pick<Props, 'onCreated' | 'onUnsure'> & { client: Client }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('public');
  const [joinPolicy, setJoinPolicy] = useState<JoinPolicy>('open');
  const [photo, setPhoto] = useState<{ uri: string; id: string | null } | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [errors, setErrors] = useState<GroupErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set before the call, before busy disables the button, so a second quick
  // press makes no second group; left set once made, as the screen leaves.
  const creating = useRef(false);
  const sendKey = useSendKey();
  // Cancel or Back while creating: the lists still read again, but nothing opens.
  const open = useRef(true);
  useEffect(() => () => void (open.current = false), []);
  const uploading = photo !== null && photo.id === null;
  // The choice made for a public group comes back when Public does.
  const asks = visibility === 'private';
  const policy: JoinPolicy = asks ? 'approval' : joinPolicy;

  async function choosePhoto() {
    setPhotoError(null);
    const picked = await pickPhoto('group');
    if (!picked.ok) return setPhotoError(picked.code);
    const uri = picked.value;
    if (!uri) return;
    // A failed upload of a new photo keeps the one I had.
    const before = photo;
    setPhoto({ uri, id: null });
    const uploaded = await uploadFromDevice(client, uri, 'group');
    if (!uploaded.ok) {
      setPhoto(before);
      return setPhotoError(uploaded.code);
    }
    setPhoto({ uri, id: uploaded.value });
  }

  async function create() {
    if (creating.current) return;
    const found = validateGroup({ name, description });
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;
    creating.current = true;
    setBusy(true);
    const group = {
      name,
      description,
      photoId: photo?.id ?? null,
      visibility,
      joinPolicy: policy,
    };
    const res = await sendKey.send(group, (key) => createGroup(client, group, key));
    if (!res.ok) {
      creating.current = false;
      if (!open.current) {
        if (isLostAnswer(res.code)) onUnsure();
        return;
      }
      setBusy(false);
      return setFormError(res.code);
    }
    onCreated(res.value, open.current);
  }

  const shown = messages(errors);
  return (
    <>
      <Input
        testID="group-new-name"
        label={term('screens.groupNew.name')}
        value={name}
        onChangeText={setName}
        editable={!busy}
        error={shown.name}
      />
      <Input
        testID="group-new-description"
        label={term('screens.groupNew.description')}
        value={description}
        onChangeText={setDescription}
        editable={!busy}
        error={shown.description}
        multiline
        textAlignVertical="top"
        className="min-h-24"
      />

      <View className="flex-row flex-wrap items-center gap-3">
        {photo ? <Avatar name={t('screens.groupNew.photo')} uri={photo.uri} size="lg" /> : null}
        <View className="flex-1 gap-2" style={{ minWidth: 180 }}>
          <Button
            variant="secondary"
            label={term(photo ? 'profile.changePhoto' : 'profile.addPhoto')}
            disabled={busy || uploading}
            onPress={() => void choosePhoto()}
          />
          {photo ? (
            <Button
              variant="ghost"
              label={term('profile.removePhoto')}
              disabled={busy || uploading}
              onPress={() => setPhoto(null)}
            />
          ) : null}
        </View>
      </View>
      {uploading ? (
        <Text tone="muted" accessibilityLiveRegion="polite">
          {t('profile.uploading')}
        </Text>
      ) : null}
      {photoError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(photoError)}
        </Text>
      ) : null}

      <Choices label={term('screens.groupNew.visibility')}>
        {(Object.keys(VISIBILITY_KEYS) as Visibility[]).map((v) => (
          <Chip
            key={v}
            role="radio"
            disabled={busy}
            label={term(VISIBILITY_KEYS[v])}
            selected={visibility === v}
            onPress={() => setVisibility(v)}
          />
        ))}
      </Choices>
      <Text variant="caption" tone="muted">
        {t('screens.groupNew.visibilityNote')}
      </Text>
      <Choices label={term('screens.groupNew.joinPolicy')}>
        {(Object.keys(JOIN_POLICY_KEYS) as JoinPolicy[]).map((p) => (
          <Chip
            key={p}
            role="radio"
            disabled={busy || (asks && p === 'open')}
            label={term(JOIN_POLICY_KEYS[p])}
            selected={policy === p}
            onPress={() => setJoinPolicy(p)}
          />
        ))}
      </Choices>
      {asks ? (
        <Text variant="caption" tone="muted" accessibilityLiveRegion="polite">
          {t('screens.groupNew.privateAsks')}
        </Text>
      ) : null}

      {formError ? (
        <Text tone="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {errorText(formError)}
        </Text>
      ) : null}
      <Button
        testID="group-new-create"
        label={term(busy ? 'screens.groupNew.creating' : 'screens.groupNew.create')}
        accessibilityLabel={t('screens.groupNew.create')}
        disabled={busy || uploading}
        onPress={() => void create()}
        className="w-full"
      />
    </>
  );
}

export function NewGroup({ client, onCreated, onUnsure, onCancel }: Props) {
  const [check, setCheck] = useState<Check>({ kind: 'loading' });

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void canCreateGroup(client).then((res) => {
      if (!live) return;
      setCheck(
        !res.ok
          ? { kind: 'error', code: res.code }
          : res.value
            ? { kind: 'refused', refusal: res.value }
            : { kind: 'allowed' },
      );
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  let body: ReactNode;
  if (!client) body = <Text tone="muted">{errorText('unavailable')}</Text>;
  else if (check.kind === 'loading') {
    body = <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  } else if (check.kind === 'error') {
    body = (
      <ErrorState
        title={errorText(check.code)}
        retryLabel={term('app.error.retry')}
        onRetry={() => {
          setCheck({ kind: 'loading' });
          setAttempt((a) => a + 1);
        }}
      />
    );
  } else if (check.kind === 'refused') {
    body = (
      <View className="gap-4">
        <Text accessibilityRole="alert">
          <ShownText value={createRefusal(check.refusal)} />
        </Text>
        <Button
          variant="secondary"
          label={term('screens.groupNew.back')}
          onPress={onCancel}
          className="self-start"
        />
      </View>
    );
  } else body = <Form client={client} onCreated={onCreated} onUnsure={onUnsure} />;

  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ScreenTop
        title={term('screens.groupNew.title')}
        action={{ label: term('screens.groupNew.cancel'), onPress: onCancel }}
      />
      <FormScroll testID="group-new-scroll" contentContainerClassName="gap-5 px-4 pb-10 pt-3">
        {body}
      </FormScroll>
    </SafeAreaView>
  );
}
