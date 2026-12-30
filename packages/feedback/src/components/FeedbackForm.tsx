import Ionicons from '@expo/vector-icons/Ionicons';
import { t, term, type TKey } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { color, softShadow } from '@kv/ui';
import { Button, Chip, Input, Sheet, Text, useColorScheme } from '@kv/ui/native';
import { useRef, useState, type ComponentRef } from 'react';
import { Pressable, View, type TextInput } from 'react-native';

import {
  AREAS,
  charsLeft,
  validateFeedback,
  type Area,
  type FeedbackDraft,
  type FeedbackProblem,
  type Kind,
  type WaitingItem,
} from '../item';
import { FeedbackLayout, FeedbackTop } from './FeedbackLayout';
import { ScreenshotsField, type ScreenshotsFieldProps } from './ScreenshotsField';

/** The Screenshots block, for an account that may attach them (US-FB-04). */
export type ScreenshotsOption = Omit<ScreenshotsFieldProps, 'onOpen'> & {
  /** A tap on a thumbnail, with the draft as it stands. */
  onOpen: (index: number, draft: FeedbackDraft) => void;
};

export type FeedbackFormProps = {
  kind: Kind;
  /** The item coming back from Review (Edit), or null for a new one. */
  initial: WaitingItem | null;
  /** "Where in the app?" for a new item, such as the part an error screen was in. */
  area?: Area | null;
  maxTextChars: number;
  /** A draft that passed validation, for Review. */
  onCheck: (draft: FeedbackDraft) => void;
  /** Cancel, then "Keep it": the screen saves it as waiting. */
  onKeep: (draft: FeedbackDraft) => void;
  /** Cancel with nothing written, or "Discard". */
  onDiscard: () => void;
  /** Null hides the block: a visitor, an account that can't post, or screenshots off. */
  screenshots?: ScreenshotsOption | null;
  /** A visitor keeps an item for the sign-in link, not for Settings (US-FB-13). */
  visitor?: boolean;
};

/** Shown from this many characters left. */
const COUNT_FROM = 100;

const EMPTY: Record<Kind, TKey> = {
  problem: 'feedback.write.whatEmpty',
  idea: 'feedback.write.ideaEmpty',
};

/** A field's error, or its count once it is close to the limit. */
function fieldNote(value: string, max: number, problem: FeedbackProblem | undefined, empty: TKey) {
  const left = charsLeft(value, max);
  if (problem?.code === 'required') return { error: t(empty) };
  if (problem?.code === 'invalid') return { error: t('feedback.write.invalid') };
  if (left < 0) return { error: t('feedback.write.charsOver', { count: -left }) };
  return { count: left <= COUNT_FROM ? t('feedback.write.charsLeft', { count: left }) : null };
}

/**
 * The write screens (US-FB-03, US-FB-05): "Something isn't working" or "An
 * idea". Nothing is sent from here: a checked draft goes to Review.
 */
export function FeedbackForm({
  kind,
  initial,
  area: preset = null,
  maxTextChars,
  onCheck,
  onKeep,
  onDiscard,
  screenshots = null,
  visitor = false,
}: FeedbackFormProps) {
  const idea = kind === 'idea';
  const [text, setText] = useState(initial?.text ?? '');
  const [detail, setDetail] = useState(initial?.detail ?? '');
  const [area, setArea] = useState<Area | null>(initial ? initial.area : preset);
  // Shown after "Check before sending"; writing in a field clears its own.
  const [problems, setProblems] = useState<FeedbackProblem[]>([]);
  const [asking, setAsking] = useState(false);
  const textRef = useRef<ComponentRef<typeof TextInput>>(null);
  const detailRef = useRef<ComponentRef<typeof TextInput>>(null);

  const draft = (): FeedbackDraft => ({
    kind,
    text,
    area: idea ? null : area,
    detail: idea && detail.trim() !== '' ? detail : null,
    ...(screenshots ? { screenshots: screenshots.list } : {}),
  });
  const textNote = fieldNote(
    text,
    maxTextChars,
    problems.find((p) => p.field === 'text'),
    EMPTY[kind],
  );
  const detailNote = fieldNote(
    detail,
    maxTextChars,
    problems.find((p) => p.field === 'detail'),
    EMPTY[kind],
  );
  const over = charsLeft(text, maxTextChars) < 0 || (idea && charsLeft(detail, maxTextChars) < 0);

  function check() {
    const found = validateFeedback(draft(), { maxTextChars });
    setProblems(found);
    if (found.length === 0) return onCheck(draft());
    // Focus goes to the first field with a problem, where its alert is read.
    (found.some((p) => p.field === 'text') ? textRef : detailRef).current?.focus();
  }

  function cancel() {
    if (text.trim() === '' && detail.trim() === '' && !screenshots?.list.length) return onDiscard();
    setAsking(true);
  }

  return (
    <FeedbackLayout
      top={
        <FeedbackTop
          title={term(`feedback.kinds.${kind}`)}
          action={{ label: term('feedback.write.cancel'), onPress: cancel }}
        />
      }
      footer={
        <Button
          testID="feedback-check"
          label={term('feedback.write.check')}
          disabled={over}
          onPress={check}
        />
      }
    >
      <View className="gap-2">
        <Input
          ref={textRef}
          testID="feedback-text"
          label={term(idea ? 'feedback.write.idea' : 'feedback.write.what')}
          placeholder={idea ? undefined : t('feedback.write.whatPlaceholder')}
          value={text}
          onChangeText={(v) => {
            setText(v);
            setProblems((p) => p.filter((x) => x.field !== 'text'));
          }}
          multiline
          textAlignVertical="top"
          className="min-h-28"
          error={textNote.error}
        />
        {!textNote.error && textNote.count ? <Count text={textNote.count} /> : null}
        {!textNote.error && !idea ? (
          <Text variant="caption" tone="muted">
            <Term k="feedback.write.hint" />
          </Text>
        ) : null}
        {!textNote.error ? (
          <Text variant="caption" tone="muted">
            <Term k="feedback.write.public" />
          </Text>
        ) : null}
      </View>
      {idea ? (
        <View className="gap-2">
          <Input
            ref={detailRef}
            label={term('feedback.write.detail')}
            value={detail}
            onChangeText={(v) => {
              setDetail(v);
              setProblems((p) => p.filter((x) => x.field !== 'detail'));
            }}
            multiline
            textAlignVertical="top"
            className="min-h-28"
            error={detailNote.error}
          />
          {!detailNote.error && detailNote.count ? <Count text={detailNote.count} /> : null}
        </View>
      ) : (
        <AreaField value={area} onChange={setArea} />
      )}
      {screenshots ? (
        <ScreenshotsField {...screenshots} onOpen={(i) => screenshots.onOpen(i, draft())} />
      ) : null}
      {idea ? (
        <Text variant="caption" tone="muted" className="mx-1">
          <Term k="feedback.write.ideaNote" />
        </Text>
      ) : null}
      <Sheet
        open={asking}
        onOpenChange={setAsking}
        title={term('feedback.write.keepTitle')}
        description={term(visitor ? 'feedback.write.keepBodyVisitor' : 'feedback.write.keepBody')}
      >
        <Button
          label={term('feedback.write.keep')}
          onPress={() => {
            setAsking(false);
            onKeep(draft());
          }}
        />
        <Button
          variant="destructive"
          label={term('feedback.write.discard')}
          onPress={() => {
            setAsking(false);
            onDiscard();
          }}
        />
        <Button
          variant="ghost"
          label={term('feedback.write.keepWriting')}
          onPress={() => setAsking(false)}
        />
      </Sheet>
    </FeedbackLayout>
  );
}

function Count({ text }: { text: string }) {
  return (
    <Text variant="caption" tone="muted" accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

/** "Where in the app?": one part of the app, or none. */
function AreaField({ value, onChange }: { value: Area | null; onChange: (a: Area) => void }) {
  const scheme = useColorScheme();
  const [open, setOpen] = useState(false);
  const shown = value ? t(`feedback.areas.${value}`) : t('feedback.write.whereUnset');
  return (
    <View className="gap-2">
      <Text variant="label">
        <Term k="feedback.write.where" />{' '}
        <Text variant="body" tone="muted" className="text-label">
          <Term k="feedback.optional" />
        </Text>
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('feedback.write.whereButton', { value: shown })}
        aria-haspopup="dialog"
        onPress={() => setOpen(true)}
        className="min-h-button bg-card dark:bg-card-dark w-full flex-row items-center justify-between rounded-full px-4 active:scale-[0.97]"
        style={softShadow}
      >
        <Text variant="label">{shown}</Text>
        <Ionicons name="chevron-down" size={20} color={color('foreground', scheme)} />
      </Pressable>
      <Sheet open={open} onOpenChange={setOpen} title={term('feedback.write.where')}>
        <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
          {AREAS.map((code) => (
            <Chip
              key={code}
              role="radio"
              label={term(`feedback.areas.${code}`)}
              selected={value === code}
              onPress={() => {
                onChange(code);
                setOpen(false);
              }}
            />
          ))}
        </View>
        <Button
          variant="ghost"
          label={term('feedback.write.whereClose')}
          onPress={() => setOpen(false)}
        />
      </Sheet>
    </View>
  );
}
