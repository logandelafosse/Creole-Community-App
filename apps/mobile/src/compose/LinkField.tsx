// The composer's link: a field that, once left, asks for the page's preview
// (K48) and shows it as a card. Removing the card removes the link.
import type { LinkPreview } from '@kv/content';
import { LinkPreviewCard } from '@kv/content/native';
import { term, type TermRef } from '@kv/localization';
import { Input } from '@kv/ui/native';
import { View } from 'react-native';

type Props = {
  value: string;
  onChange: (link: string) => void;
  /** The field was left. */
  onLeave: () => void;
  /** The newest preview asked for; shown while it is this link's. */
  preview: LinkPreview | null;
  error?: TermRef;
  onRemove: () => void;
  /** While the post is being sent. */
  disabled?: boolean;
};

export function LinkField({ value, onChange, onLeave, preview, error, onRemove, disabled }: Props) {
  return (
    <View className="gap-3">
      <Input
        testID="compose-link"
        label={term('screens.compose.link')}
        value={value}
        onChangeText={onChange}
        onBlur={onLeave}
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
