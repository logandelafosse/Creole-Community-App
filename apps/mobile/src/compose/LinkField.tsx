// The composer's link: a field that, once left, asks for the page's preview
// (K48) and shows it as a card. Removing the card removes the link.
import { unfurlLink, validatePost, type LinkPreview } from '@kv/content';
import { LinkPreviewCard } from '@kv/content/native';
import type { Client } from '@kv/kernel';
import { term, type TermRef } from '@kv/localization';
import { Input } from '@kv/ui/native';
import { useRef, useState } from 'react';
import { View } from 'react-native';

type Props = {
  client: Client | null;
  value: string;
  onChange: (link: string) => void;
  error?: TermRef;
  onRemove: () => void;
  /** While the post is being sent. */
  disabled?: boolean;
};

export function LinkField({ client, value, onChange, error, onRemove, disabled }: Props) {
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  // Only the latest request's reply is shown: an older, slower one is dropped.
  const requests = useRef(0);

  async function requestPreview() {
    const mine = ++requests.current;
    const url = value.trim();
    if (!client || url === '' || validatePost({ text: '', link: url, photoCount: 0 }).link) {
      return setPreview(null);
    }
    const res = await unfurlLink(client, url);
    if (mine !== requests.current) return;
    // A link with no preview still goes with the post.
    setPreview(res.ok && res.value ? res.value : null);
  }

  return (
    <View className="gap-3">
      <Input
        testID="compose-link"
        label={term('screens.compose.link')}
        value={value}
        onChangeText={(v) => {
          setPreview(null);
          onChange(v);
        }}
        onBlur={() => void requestPreview()}
        editable={!disabled}
        error={error}
        keyboardType="url"
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="URL"
      />
      {preview && preview.url === value.trim() ? (
        <LinkPreviewCard preview={preview} onRemove={onRemove} />
      ) : null}
    </View>
  );
}
