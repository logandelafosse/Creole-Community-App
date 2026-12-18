// The sheets on the post screen: the post's and a comment's menu (Edit and
// Delete for the author, Report for others, and Hide for the group's
// organizers), the question before a delete, and the post editor.
import type { ContentLanguage, Post, PostEdit } from '@kv/content';
import { errorText, t, term, type TKey } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Chip, Input, Sheet, Text } from '@kv/ui/native';
import { useState } from 'react';
import { View } from 'react-native';

/** What a menu is open on: the post, or one comment. */
export type MenuTarget = { type: 'post' } | { type: 'comment'; id: string };

type MenuProps = {
  target: MenuTarget | null;
  mine: boolean;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onReport: () => void;
  /** Offered on others' posts and comments to the group's organizers (K89). */
  onHide?: () => void;
};

/** The author's choices, or Report (and Hide, for an organizer) for anyone else. */
export function ItemMenu({ target, mine, onClose, onEdit, onDelete, onReport, onHide }: MenuProps) {
  const post = target?.type === 'post';
  return (
    <Sheet
      open={target !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={term(post ? 'screens.post.postMenuTitle' : 'screens.post.commentMenuTitle')}
    >
      <View className="gap-2">
        {mine && post ? (
          <Button
            testID="post-menu-edit"
            variant="secondary"
            label={term('screens.post.edit')}
            onPress={onEdit}
          />
        ) : null}
        {mine ? (
          <Button
            testID="post-menu-delete"
            variant="destructive"
            label={term(post ? 'screens.post.deletePost' : 'screens.post.deleteComment')}
            onPress={onDelete}
          />
        ) : (
          <Button
            testID="post-menu-report"
            variant="destructive"
            label={term(post ? 'screens.post.reportPost' : 'screens.post.reportComment')}
            onPress={onReport}
          />
        )}
        {!mine && onHide ? (
          <Button
            testID="post-menu-hide"
            variant="secondary"
            label={term(post ? 'screens.post.hidePost' : 'screens.post.hideComment')}
            onPress={onHide}
          />
        ) : null}
        <Button variant="ghost" label={term('screens.post.close')} onPress={onClose} />
      </View>
    </Sheet>
  );
}

type ConfirmProps = {
  target: MenuTarget | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

/** Asks once before a delete, and says it can't be undone. */
export function DeleteConfirm({ target, busy, onCancel, onConfirm }: ConfirmProps) {
  const post = target?.type === 'post';
  return (
    <Sheet
      open={target !== null}
      onOpenChange={(open) => (open ? undefined : onCancel())}
      title={term(post ? 'screens.post.deletePostTitle' : 'screens.post.deleteCommentTitle')}
      description={term('screens.post.deleteBody')}
    >
      <View className="gap-2">
        <Button
          testID="post-delete-confirm"
          variant="destructive"
          label={term('screens.post.deleteYes')}
          disabled={busy}
          onPress={onConfirm}
        />
        <Button variant="ghost" label={term('screens.post.cancel')} onPress={onCancel} />
      </View>
    </Sheet>
  );
}

const LANGUAGES: { value: ContentLanguage; k: TKey }[] = [
  { value: 'en', k: 'language.en' },
  { value: 'fr', k: 'language.fr' },
  { value: 'lou', k: 'language.lou' },
];

const isLanguage = (v: string): v is ContentLanguage => v === 'en' || v === 'fr' || v === 'lou';

type EditProps = {
  open: boolean;
  post: Post;
  onClose: () => void;
  /** Saves the edit: null when saved, else the refusal's code. */
  onSave: (patch: PostEdit) => Promise<string | null>;
};

/** Change a post's text and its language. Photos, link and group stay as they are. */
export function EditPostSheet({ open, post, onClose, onSave }: EditProps) {
  const was: { text: string; language: ContentLanguage } = {
    text: post.text ?? '',
    language: isLanguage(post.contentLanguage) ? post.contentLanguage : 'en',
  };
  const [text, setText] = useState(was.text);
  const [language, setLanguage] = useState<ContentLanguage>(was.language);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A post with no photo or link needs some text.
  const empty = text.trim() === '' && post.photoMediaIds.length === 0 && !post.linkUrl;
  // Only what changed is sent; with nothing changed there is nothing to save.
  const patch: PostEdit = {
    ...(text.trim() !== was.text.trim() ? { text: text.trim() } : {}),
    ...(language !== was.language ? { contentLanguage: language } : {}),
  };
  const changed = Object.keys(patch).length > 0;

  const save = async () => {
    setSaving(true);
    setError(null);
    const code = await onSave(patch);
    setSaving(false);
    if (code) setError(code);
    else onClose();
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={term('screens.post.editTitle')}
    >
      <View className="gap-3">
        <Input
          testID="post-edit-text"
          label={term('screens.post.editText')}
          value={text}
          onChangeText={setText}
          multiline
        />
        <Text variant="label">
          <ShownText value={term('screens.post.editLanguage')} />
        </Text>
        <View
          className="flex-row flex-wrap gap-2"
          accessibilityRole="radiogroup"
          accessibilityLabel={t('screens.post.editLanguage')}
        >
          {LANGUAGES.map((l) => (
            <Chip
              key={l.value}
              testID={`post-edit-language-${l.value}`}
              role="radio"
              label={term(l.k)}
              selected={language === l.value}
              onPress={() => setLanguage(l.value)}
            />
          ))}
        </View>
        {error ? (
          <Text tone="destructive" accessibilityRole="alert">
            {errorText(error)}
          </Text>
        ) : null}
        <Button
          testID="post-edit-save"
          label={term('screens.post.save')}
          disabled={saving || empty || !changed}
          onPress={() => void save()}
        />
        <Button variant="ghost" label={term('screens.post.cancel')} onPress={onClose} />
      </View>
    </Sheet>
  );
}
