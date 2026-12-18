import { setUiLanguage, t, term } from '@kv/localization';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Pressable, Text as RNText } from 'react-native';

import {
  Avatar,
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  initials,
  Input,
  ListRow,
  Tabs,
  TabsContent,
  Text,
} from '../native';
import {
  clippingRisks,
  smallTouchTargets,
  unlabeledControls,
} from '../../../../tools/jest/a11y-helpers';

// Labels here are placeholder English test strings; the kit itself holds no text.
const kit = {
  Button: <Button label="Save" onPress={() => {}} />,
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
  Chip: <Chip label="Gardening" selected={false} onPress={() => {}} />,
  'Chip selected': <Chip label="Gardening" selected onPress={() => {}} />,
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
};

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

  test('Avatar is an image named after the person', async () => {
    await render(<Avatar name="Ada Lovelace" />);
    expect(screen.getByRole('image', { name: 'Ada Lovelace' })).toBeTruthy();
    expect(initials('Ada King Lovelace')).toBe('AL');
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
