import { setUiLanguage, t, term } from '@kv/localization';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, Pressable, StyleSheet, Text as RNText } from 'react-native';

import {
  Avatar,
  Badge,
  Button,
  Card,
  Chip,
  CoveredPhoto,
  EmptyState,
  ErrorState,
  ErrorStateAction,
  initials,
  Input,
  ListRow,
  SwitchRow,
  Tabs,
  TabsContent,
  Text,
} from '../native';
import {
  clippingRisks,
  smallTouchTargets,
  unlabeledControls,
} from '../../../../tools/jest/a11y-helpers';
import { color } from '../tokens';

// Labels here are placeholder English test strings; the kit itself holds no text.
const kit = {
  Button: <Button label="Save" onPress={() => {}} />,
  'Button muted': <Button variant="muted" label="Edit" onPress={() => {}} />,
  Input: <Input label="Display name" error="Required" />,
  Card: (
    <Card>
      <Text>Body</Text>
    </Card>
  ),
  Avatar: <Avatar name="Ada Lovelace" />,
  'Avatar xl': <Avatar name="Ada Lovelace" size="xl" />,
  ListRow: <ListRow title="Notifications" subtitle="On" onPress={() => {}} />,
  'ListRow card': <ListRow variant="card" title="Notifications" subtitle="On" onPress={() => {}} />,
  'ListRow disabled': <ListRow title="Notifications" subtitle="Off" disabled onPress={() => {}} />,
  Chip: <Chip label="Gardening" selected={false} onPress={() => {}} />,
  'Chip selected': <Chip label="Gardening" selected onPress={() => {}} />,
  CoveredPhoto: (
    <CoveredPhoto
      uri="https://a.test/1.jpg"
      wait="loading"
      label="A photo"
      showLabel="Show"
      loading="Loading"
      missing="Gone"
      failed="Not loaded"
      retryLabel="Try again"
      onRetry={() => {}}
    />
  ),
  Badge: <Badge label="New" />,
  'Badge strong': <Badge label="2" tone="strong" />,
  SwitchRow: <SwitchRow label="New followers" value onValueChange={() => {}} />,
  Tabs: (
    <Tabs
      value="a"
      onValueChange={() => {}}
      tabs={[
        { value: 'a', label: 'First' },
        { value: 'b', label: 'Second' },
      ]}
    >
      <TabsContent value="a">
        <Text>A</Text>
      </TabsContent>
    </Tabs>
  ),
  EmptyState: (
    <EmptyState
      title="Nothing yet"
      body="Come back later"
      action={{ label: 'Refresh', onPress: () => {} }}
    />
  ),
  ErrorState: <ErrorState title="Something went wrong" retryLabel="Try again" onRetry={() => {}} />,
  'ErrorState with a second action': (
    <ErrorStateAction action={<SecondAction />}>
      <ErrorState title="Something went wrong" retryLabel="Try again" onRetry={() => {}} />
    </ErrorStateAction>
  ),
};

function SecondAction() {
  return <Button variant="ghost" label="Tell someone" onPress={() => {}} />;
}

describe.each(Object.entries(kit))('%s', (_name, element) => {
  test('every control has a label', async () => {
    const { toJSON } = await render(element);
    expect(unlabeledControls(toJSON() as never)).toEqual([]);
  });

  test('every pressable is at least 44 points', async () => {
    const { toJSON } = await render(element);
    expect(smallTouchTargets(toJSON() as never)).toEqual([]);
  });

  test('no text can clip at the largest text size', async () => {
    const { toJSON } = await render(element);
    expect(clippingRisks(toJSON() as never)).toEqual([]);
  });
});

describe('queries by role and label', () => {
  test('a strong Badge is an accent pill whose number reads on it', async () => {
    await render(<Badge label="3" tone="strong" />);
    const text = screen.getByText('3');
    expect(text.props.className).toContain('text-accent-foreground');
    expect(screen.toJSON()).toMatchObject({
      props: { className: expect.stringContaining('bg-accent ') },
    });
  });

  test('ErrorState shows only its retry without a second action', async () => {
    const onRetry = jest.fn();
    await render(
      <ErrorState title="Something went wrong" retryLabel="Try again" onRetry={onRetry} />,
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test('ErrorState shows the second action a provider above it gives, under the retry', async () => {
    await render(
      <ErrorStateAction action={<SecondAction />}>
        <ErrorState title="Something went wrong" retryLabel="Try again" onRetry={() => {}} />
      </ErrorStateAction>,
    );
    expect(screen.getAllByRole('button').map((b) => b.props.accessibilityLabel)).toEqual([
      'Try again',
      'Tell someone',
    ]);
  });

  test('a provider with no action turns off one set further up', async () => {
    await render(
      <ErrorStateAction action={<SecondAction />}>
        <ErrorStateAction action={null}>
          <ErrorState title="Something went wrong" retryLabel="Try again" onRetry={() => {}} />
        </ErrorStateAction>
      </ErrorStateAction>,
    );
    expect(screen.queryByRole('button', { name: 'Tell someone' })).toBeNull();
  });

  test("an inline ErrorState (a section or a card) leaves the layout's second action off", async () => {
    await render(
      <ErrorStateAction action={<SecondAction />}>
        <ErrorState title="Something went wrong" retryLabel="Try again" onRetry={() => {}} inline />
      </ErrorStateAction>,
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tell someone' })).toBeNull();
  });

  test('a disabled ListRow is still a named button, says it is disabled, and ignores presses', async () => {
    const onPress = jest.fn();
    await render(<ListRow title="Send" subtitle="Not now" disabled onPress={onPress} />);
    const row = screen.getByRole('button', { name: 'Send, Not now' });
    expect(row).toBeDisabled();
    fireEvent.press(row);
    expect(onPress).not.toHaveBeenCalled();
  });

  test('Button is a named button and fires onPress', async () => {
    const onPress = jest.fn();
    await render(<Button label="Save" onPress={onPress} />);
    fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(onPress).toHaveBeenCalled();
  });

  test('a disabled Button says so', async () => {
    await render(<Button label="Save" disabled onPress={() => {}} />);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  test('Input is found by its label and announces errors', async () => {
    await render(<Input label="Email" error="Enter an email" />);
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an email');
  });

  test('Tabs mark the selected tab', async () => {
    await render(
      <Tabs
        value="b"
        onValueChange={() => {}}
        tabs={[
          { value: 'a', label: 'First' },
          { value: 'b', label: 'Second' },
        ]}
      >
        <></>
      </Tabs>,
    );
    expect(screen.getByRole('tab', { name: 'Second', selected: true })).toBeTruthy();
  });

  // #165: the selected segment is a white pill on a sand track, under 3:1, so it also has an edge.
  test('Tabs draw an edge and a bold label on the selected tab only', async () => {
    await render(
      <Tabs
        value="b"
        onValueChange={() => {}}
        tabs={[
          { value: 'a', label: 'First' },
          { value: 'b', label: 'Second' },
        ]}
      >
        <></>
      </Tabs>,
    );
    const selected = screen.getByRole('tab', { name: 'Second' });
    const other = screen.getByRole('tab', { name: 'First' });
    const classes = (node: { props: Record<string, unknown> }) =>
      String(node.props.className).split(/\s+/);
    expect(classes(selected)).toEqual(
      expect.arrayContaining(['border', 'border-foreground', 'dark:border-foreground-dark']),
    );
    expect(classes(other)).toEqual(expect.arrayContaining(['border', 'border-transparent']));
    expect(classes(other)).not.toContain('border-foreground');
    expect(screen.getByText('Second').props.className).toContain('font-body-bold');
  });

  test('Chip is a checkbox that says whether it is on', async () => {
    const onPress = jest.fn();
    await render(<Chip label="Gardening" selected onPress={onPress} />);
    const chip = screen.getByRole('checkbox', { name: 'Gardening' });
    expect(chip).toBeChecked();
    fireEvent.press(chip);
    expect(onPress).toHaveBeenCalled();
  });

  test('a radio Chip is a radio', async () => {
    await render(<Chip role="radio" label="Fluent" selected={false} onPress={() => {}} />);
    expect(screen.getByRole('radio', { name: 'Fluent' })).not.toBeChecked();
  });

  test('a disabled Chip says so and ignores presses', async () => {
    const onPress = jest.fn();
    await render(<Chip role="radio" label="Fluent" selected={false} disabled onPress={onPress} />);
    const chip = screen.getByRole('radio', { name: 'Fluent' });
    expect(chip).toBeDisabled();
    fireEvent.press(chip);
    expect(onPress).not.toHaveBeenCalled();
  });

  test('SwitchRow is one named switch; the whole row flips it', async () => {
    const onValueChange = jest.fn();
    await render(<SwitchRow label="New followers" value={false} onValueChange={onValueChange} />);
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    const toggle = screen.getByRole('switch', { name: 'New followers' });
    expect(toggle).not.toBeChecked();
    fireEvent.press(screen.getByText('New followers'));
    expect(onValueChange).toHaveBeenCalledWith(true);
  });

  test('SwitchRow on web draws the switch with no control of its own', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    const onValueChange = jest.fn();
    await render(
      <SwitchRow label="New followers" value onValueChange={onValueChange} testID="row" />,
    );
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    expect(screen.getByRole('switch', { name: 'New followers' })).toBeChecked();
    const look = screen.getByTestId('row-control', { includeHiddenElements: true });
    // A plain view, not the platform switch (a checkbox input on web).
    expect(look.type).toBe('View');
    expect(look.props).toMatchObject({ pointerEvents: 'none', 'aria-hidden': true });
    fireEvent.press(screen.getByText('New followers'));
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith(false);
    os.restore();
  });

  test('a disabled SwitchRow says so and ignores presses', async () => {
    const onValueChange = jest.fn();
    await render(<SwitchRow label="New followers" value disabled onValueChange={onValueChange} />);
    const toggle = screen.getByRole('switch', { name: 'New followers' });
    expect(toggle).toBeDisabled();
    fireEvent.press(toggle);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test('the SwitchRow off track keeps 3:1 against the card', async () => {
    await render(
      <SwitchRow label="New followers" value={false} testID="s" onValueChange={() => {}} />,
    );
    const control = screen.getByTestId('s-control', { includeHiddenElements: true });
    expect(control.props.tintColor).toBe(color('muted-foreground'));
    expect(StyleSheet.flatten(control.props.style).backgroundColor).toBe(color('muted-foreground'));
  });

  test('Avatar is an image named after the person', async () => {
    await render(<Avatar name="Ada Lovelace" />);
    expect(screen.getByRole('image', { name: 'Ada Lovelace' })).toBeTruthy();
    expect(initials('Ada King Lovelace')).toBe('AL');
  });

  test('Avatar shows initials for a photo that fails, and tries the next one', async () => {
    const photo = () => {
      const [frame] = screen.getByRole('image', { name: 'Ada Lovelace' }).children;
      if (!frame || typeof frame === 'string') throw new Error('an empty frame');
      return frame;
    };
    const { rerender } = await render(<Avatar name="Ada Lovelace" uri="https://a.test/1.jpg" />);
    await fireEvent(photo(), 'error');
    expect(photo()).toHaveTextContent('AL');
    await rerender(<Avatar name="Ada Lovelace" uri="https://a.test/2.jpg" />);
    expect(photo().props.source).toEqual({ uri: 'https://a.test/2.jpg' });
  });

  test('ErrorState shows an alert and a retry button', async () => {
    const onRetry = jest.fn();
    await render(
      <ErrorState title="Something went wrong" retryLabel="Try again" onRetry={onRetry} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
    fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe('the checks catch bad controls', () => {
  test('a control with no label fails', async () => {
    const { toJSON } = await render(<Pressable accessibilityRole="button" onPress={() => {}} />);
    expect(unlabeledControls(toJSON() as never)).toHaveLength(1);
  });

  test('a small pressable fails', async () => {
    const { toJSON } = await render(
      <Pressable accessibilityRole="button" accessibilityLabel="Close" className="h-6 w-6" />,
    );
    expect(smallTouchTargets(toJSON() as never)).toHaveLength(1);
  });

  test('text with scaling off or a fixed height fails', async () => {
    const { toJSON } = await render(
      <RNText allowFontScaling={false} className="h-6">
        Hi
      </RNText>,
    );
    expect(clippingRisks(toJSON() as never)).toEqual(
      expect.arrayContaining(['font scaling turned off', 'fixed height "h-6"']),
    );
  });
});

describe('catalog text in the kit', () => {
  afterEach(() => act(() => setUiLanguage('en')));

  test('a term label shows English with the marker when no checked term exists', async () => {
    setUiLanguage('lou');
    await render(<Button label={term('app.error.retry')} onPress={() => {}} />);
    expect(screen.getByRole('button', { name: `Try again. ${t('term.unchecked')}` })).toBeTruthy();
    expect(screen.getAllByTestId('term-marker', { includeHiddenElements: true })).toHaveLength(1);
  });

  test('in English the same label has no marker', async () => {
    await render(<Button label={term('app.error.retry')} onPress={() => {}} />);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryAllByTestId('term-marker', { includeHiddenElements: true })).toHaveLength(0);
  });
});
