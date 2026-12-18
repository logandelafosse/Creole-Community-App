import { term, type Shown } from '@kv/localization';
import { ShownText, Term } from '@kv/localization/native';
import { openExternal } from '@kv/kernel/native';
import { Button, Card, Text } from '@kv/ui/native';
import { View } from 'react-native';

import type { Actor } from '../index';
import { CONTACT_FIELDS, DAYS } from '../pages';

const KNOWN_TYPES = [
  'cultural',
  'language',
  'education',
  'music',
  'media',
  'food',
  'faith',
  'business',
  'government',
  'nonprofit',
  'other',
] as const;

/** An organization type's name, or its code when the catalog doesn't know it. */
export function organizationTypeLabel(code: string): Shown {
  const known = KNOWN_TYPES.find((k) => k === code);
  return known ? term(`pages.types.${known}`) : code;
}

function Link({ url }: { url: string }) {
  return (
    <Button
      variant="ghost"
      accessibilityRole="link"
      className="self-start"
      label={url}
      onPress={() => void openExternal(url)}
    />
  );
}

/** What a page tells members: its kind, contact, links and hours. Empty parts are left out. */
export function PageDetails({ page }: { page: Actor }) {
  const contact = CONTACT_FIELDS.filter((f) => page.contact[f]);
  const days = DAYS.filter((d) => page.hours[d]);
  if (!page.organizationType && !contact.length && !page.links.length && !days.length) return null;
  return (
    <Card testID="page-details">
      {page.organizationType ? (
        <Text variant="label">
          <ShownText value={organizationTypeLabel(page.organizationType)} />
        </Text>
      ) : null}
      {contact.map((f) => (
        <View key={f} className="gap-0.5">
          <Text variant="caption" tone="muted">
            <Term k={`pages.contact.${f}`} />
          </Text>
          {f === 'website' ? <Link url={page.contact[f] ?? ''} /> : <Text>{page.contact[f]}</Text>}
        </View>
      ))}
      {page.links.length ? (
        <View className="gap-1">
          <Text variant="caption" tone="muted">
            <Term k="pages.links" />
          </Text>
          {page.links.map((url) => (
            <Link key={url} url={url} />
          ))}
        </View>
      ) : null}
      {days.length ? (
        <View className="gap-1">
          <Text variant="caption" tone="muted">
            <Term k="pages.hours" />
          </Text>
          {days.map((d) => (
            <View key={d} className="flex-row gap-3">
              <Text className="w-28">
                <Term k={`pages.days.${d}`} />
              </Text>
              <Text className="flex-1">{page.hours[d]}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </Card>
  );
}
