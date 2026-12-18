// The page edit form (K80). It only edits a draft; the screen saves it.
import { errorText, t, term, type Shown } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { Button, Chip, Input, Text } from '@kv/ui/native';
import { View } from 'react-native';

import { CONTACT_FIELDS, DAYS, type PageDraft, type PageErrors, type PageField } from '../pages';

import { organizationTypeLabel } from './PageDetails';

export type PageFormProps = {
  draft: PageDraft;
  onChange: (draft: PageDraft) => void;
  /** Organization type codes to choose from, in order. */
  types: string[];
  /** Field errors from validatePage, shown under each field. */
  errors?: PageErrors;
  /** An error code for the whole form, such as `network`. */
  formError?: string | null;
  submitLabel: Shown;
  onSubmit: () => void;
  busy?: boolean;
};

const fieldError = (errors: PageErrors | undefined, field: PageField) => {
  const code = errors?.[field];
  return code ? term(`pages.fieldErrors.${code}`) : undefined;
};

export function PageForm({
  draft,
  onChange,
  types,
  errors,
  formError,
  submitLabel,
  onSubmit,
  busy = false,
}: PageFormProps) {
  const set = <K extends keyof PageDraft>(key: K, value: PageDraft[K]) =>
    onChange({ ...draft, [key]: value });
  return (
    <View className="gap-5">
      <Input
        testID="page-name"
        label={term('pages.name')}
        value={draft.name}
        onChangeText={(v) => set('name', v)}
        error={fieldError(errors, 'name')}
      />
      <Input
        testID="page-description"
        label={term('pages.description')}
        value={draft.description}
        onChangeText={(v) => set('description', v)}
        error={fieldError(errors, 'description')}
        multiline
        textAlignVertical="top"
        className="min-h-24"
      />
      <View className="gap-2" accessibilityRole="radiogroup" accessibilityLabel={t('pages.type')}>
        <Text variant="label">
          <Term k="pages.type" />
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {types.map((code) => (
            <Chip
              key={code}
              testID={`page-type-${code}`}
              role="radio"
              label={organizationTypeLabel(code)}
              selected={draft.organizationType === code}
              onPress={() => set('organizationType', code)}
            />
          ))}
        </View>
      </View>
      <Text variant="label" accessibilityRole="header">
        <Term k="pages.contactTitle" />
      </Text>
      {CONTACT_FIELDS.map((f) => (
        <Input
          key={f}
          testID={`page-contact-${f}`}
          label={term(`pages.contact.${f}`)}
          value={draft.contact[f]}
          onChangeText={(v) => set('contact', { ...draft.contact, [f]: v })}
          error={fieldError(errors, f)}
          autoCapitalize={f === 'address' ? 'sentences' : 'none'}
          keyboardType={
            f === 'email'
              ? 'email-address'
              : f === 'phone'
                ? 'phone-pad'
                : f === 'website'
                  ? 'url'
                  : 'default'
          }
        />
      ))}
      <Input
        testID="page-links"
        label={term('pages.linksHint')}
        value={draft.links}
        onChangeText={(v) => set('links', v)}
        error={fieldError(errors, 'links')}
        autoCapitalize="none"
        multiline
        textAlignVertical="top"
      />
      <Text variant="label" accessibilityRole="header">
        <Term k="pages.hours" />
      </Text>
      {DAYS.map((d) => (
        <Input
          key={d}
          testID={`page-hours-${d}`}
          label={term(`pages.days.${d}`)}
          value={draft.hours[d]}
          onChangeText={(v) => set('hours', { ...draft.hours, [d]: v })}
          error={fieldError(errors, d)}
        />
      ))}
      {formError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(formError)}
        </Text>
      ) : null}
      <Button testID="page-save" label={submitLabel} disabled={busy} onPress={onSubmit} />
    </View>
  );
}
