import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import type { StoreAgeSignal } from '@kv/identity';
import { setUiLanguage, monthNames } from '@kv/localization';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, Platform, TextInput } from 'react-native';

import { Age } from '@/gate/Age';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';
import { deferred } from '../../../tools/jest/deferred';

function fakeClient(result: ReturnType<typeof ok<string>> | ReturnType<typeof err>) {
  const rpc = jest.fn(async () => result);
  const auth = { signOut: jest.fn(async () => ({ error: null })) };
  return { client: { rpc, view: jest.fn(), auth } as unknown as Client, rpc, auth };
}

async function fill(month: string, year: string) {
  await fireEvent.changeText(screen.getByLabelText('Month'), month);
  await fireEvent.changeText(screen.getByLabelText('Year'), year);
  await fireEvent.press(screen.getByLabelText('Continue'));
}

describe('age screen', () => {
  test('asks a neutral question with no age in it', async () => {
    const { client } = fakeClient(ok('pending_invite'));
    await render(
      <Age
        client={client}
        readSignal={async () => 'unknown'}
        onDone={jest.fn()}
        onIneligible={jest.fn()}
      />,
    );
    expect(screen.getByText('When were you born?')).toBeTruthy();
    expect(screen.queryByText(/18/)).toBeNull();
    expectAccessible(screen.toJSON() as never);
  });

  test('an adult result moves on with the store signal sent', async () => {
    const { client, rpc } = fakeClient(ok('pending_invite'));
    const onDone = jest.fn();
    const readSignal = jest.fn(async (): Promise<StoreAgeSignal> => 'adult');
    await render(
      <Age client={client} readSignal={readSignal} onDone={onDone} onIneligible={jest.fn()} />,
    );
    await fill('6', '1990');
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('pending_invite'));
    expect(rpc).toHaveBeenCalledWith('submit_age_check', {
      birth_year: 1990,
      birth_month: 6,
      store_signal: 'adult',
    });
  });

  test('an ineligible result signs out and closes', async () => {
    const { client, auth } = fakeClient(ok('age_ineligible'));
    const onDone = jest.fn();
    const onIneligible = jest.fn();
    await render(
      <Age
        client={client}
        readSignal={async () => 'minor'}
        onDone={onDone}
        onIneligible={onIneligible}
      />,
    );
    await fill('6', '1990');
    await waitFor(() => expect(onIneligible).toHaveBeenCalledTimes(1));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(onDone).not.toHaveBeenCalled();
  });

  function show(
    client: Client,
    readSignal = jest.fn(async (): Promise<StoreAgeSignal> => 'unknown'),
  ) {
    return render(
      <>
        <Age client={client} readSignal={readSignal} onDone={jest.fn()} onIneligible={jest.fn()} />
        <PortalHost />
      </>,
    );
  }
  const MONTH_ERROR = 'Choose your birth month, or type its name or number.';
  const YEAR_ERROR = 'Enter your birth year as four digits.';

  test('a month picked from the list fills the field and is sent', async () => {
    const { client, rpc } = fakeClient(ok('pending_invite'));
    await show(client);
    expect(screen.queryByRole('radio')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Choose your birth month' }));
    expect(screen.getAllByRole('radio').map((r) => r.props.accessibilityLabel)).toEqual(
      monthNames('en'),
    );
    await fireEvent.press(screen.getByRole('radio', { name: 'October' }));
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByLabelText('Month').props.value).toBe('October');
    await fireEvent.changeText(screen.getByLabelText('Year'), '1988');
    await fireEvent.press(screen.getByLabelText('Continue'));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('submit_age_check', {
        birth_year: 1988,
        birth_month: 10,
        store_signal: 'unknown',
      }),
    );
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  test('a typed month shows its full name when the field is left, and is marked in the list', async () => {
    await show(fakeClient(ok('pending_invite')).client);
    const field = screen.getByLabelText('Month');
    await fireEvent.changeText(field, 'oct');
    expect(field.props.value).toBe('oct');
    await fireEvent(field, 'blur');
    expect(screen.getByLabelText('Month').props.value).toBe('October');
    await fireEvent.press(screen.getByTestId('age-month-open'));
    expect(screen.getByRole('radio', { checked: true }).props.accessibilityLabel).toBe('October');
  });

  test('Cancel closes the list and keeps the month', async () => {
    await show(fakeClient(ok('pending_invite')).client);
    await fireEvent.changeText(screen.getByLabelText('Month'), '4');
    await fireEvent(screen.getByLabelText('Month'), 'blur');
    await fireEvent.press(screen.getByTestId('age-month-open'));
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByLabelText('Month').props.value).toBe('April');
  });

  test('a cleared month is no longer the one picked before', async () => {
    const { client, rpc } = fakeClient(ok('pending_invite'));
    await show(client);
    await fireEvent.press(screen.getByTestId('age-month-open'));
    await fireEvent.press(screen.getByRole('radio', { name: 'May' }));
    await fill('', '1990');
    expect(screen.getByText(MONTH_ERROR)).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
  });

  test('neither field starts filled in, and each says what it needs', async () => {
    const { client, rpc } = fakeClient(ok('pending_invite'));
    const readSignal = jest.fn(async (): Promise<StoreAgeSignal> => 'unknown');
    await show(client, readSignal);
    expect(screen.getByLabelText('Month').props.value).toBe('');
    expect(screen.getByLabelText('Year').props.value).toBe('');
    await fireEvent.press(screen.getByLabelText('Continue'));
    expect(screen.getByText(MONTH_ERROR)).toBeTruthy();
    expect(screen.getByText(YEAR_ERROR)).toBeTruthy();
    expect(readSignal).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('Year'), '1990');
    expect(screen.queryByText(YEAR_ERROR)).toBeNull();
    expect(screen.getByText(MONTH_ERROR)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('age-month-open'));
    await fireEvent.press(screen.getByRole('radio', { name: 'May' }));
    expect(screen.queryByText(MONTH_ERROR)).toBeNull();
  });

  test.each([
    ['13', '1990', MONTH_ERROR, YEAR_ERROR],
    ['ju', '1990', MONTH_ERROR, YEAR_ERROR],
    ['6', '90', YEAR_ERROR, MONTH_ERROR],
  ])('month %j and year %j are caught before anything is sent', async (month, year, said, not) => {
    const { client, rpc } = fakeClient(ok('pending_invite'));
    await show(client);
    await fill(month, year);
    expect(screen.getByText(said)).toBeTruthy();
    expect(screen.queryByText(not)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  // Which field each focus() call was for, by test id.
  function watchFocus() {
    const spy = jest.spyOn(TextInput.prototype, 'focus').mockImplementation(() => undefined);
    // React Native's own mock is shared, so it still holds the calls of earlier tests.
    spy.mockClear();
    const ids = () =>
      spy.mock.contexts.map((field) => (field as { props: { testID?: string } }).props.testID);
    return { ids, restore: () => spy.mockRestore() };
  }

  test('focus moves to the first field with a problem', async () => {
    await show(fakeClient(ok('pending_invite')).client);
    const focus = watchFocus();
    await fireEvent.press(screen.getByLabelText('Continue'));
    expect(focus.ids()).toEqual(['age-month']);
    await fill('6', '90');
    expect(focus.ids()).toEqual(['age-month', 'age-year']);
    focus.restore();
  });

  test('Enter in Month moves to Year, and Enter in Year keeps focus for its error', async () => {
    await show(fakeClient(ok('pending_invite')).client);
    const focus = watchFocus();
    await fireEvent.changeText(screen.getByLabelText('Month'), '6');
    await fireEvent(screen.getByLabelText('Month'), 'submitEditing');
    expect(focus.ids()).toEqual(['age-year']);
    const year = screen.getByLabelText('Year');
    // Both, since phones read submitBehavior and react-native-web only blurOnSubmit.
    expect(year.props).toMatchObject({ submitBehavior: 'submit', blurOnSubmit: false });
    await fireEvent.changeText(year, '90');
    await fireEvent(year, 'submitEditing');
    expect(screen.getByText(YEAR_ERROR)).toBeTruthy();
    expect(focus.ids()).toEqual(['age-year', 'age-year']);
    focus.restore();
  });

  test('iOS hears the first problem, even when its field already has focus', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'ios');
    const said = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    said.mockClear();
    await show(fakeClient(ok('pending_invite')).client);
    await fill('6', '90');
    expect(said.mock.calls).toEqual([[YEAR_ERROR]]);
    said.mockRestore();
    os.restore();
  });

  test('Enter and then Continue send one check', async () => {
    const { client, rpc } = fakeClient(ok('pending_invite'));
    let answer: (signal: StoreAgeSignal) => void = () => undefined;
    const readSignal = jest.fn(() => new Promise<StoreAgeSignal>((resolve) => (answer = resolve)));
    await show(client, readSignal);
    await fireEvent.changeText(screen.getByLabelText('Month'), '6');
    await fireEvent.changeText(screen.getByLabelText('Year'), '1990');
    await fireEvent(screen.getByLabelText('Year'), 'submitEditing');
    await fireEvent(screen.getByLabelText('Year'), 'submitEditing');
    await fireEvent.press(screen.getByLabelText('Continue'));
    await act(async () => answer('unknown'));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    expect(readSignal).toHaveBeenCalledTimes(1);
  });

  test('a store signal that comes after the screen closed sends nothing', async () => {
    const { client, rpc } = fakeClient(ok('pending_invite'));
    const signal = deferred<StoreAgeSignal>();
    const { unmount } = await show(
      client,
      jest.fn(() => signal.promise),
    );
    await fill('6', '1990');
    await unmount();
    await act(() => signal.resolve('unknown'));
    expect(rpc).not.toHaveBeenCalled();
  });

  test('the month names follow the UI language, from the device, and a chosen month follows it too', async () => {
    await show(fakeClient(ok('pending_invite')).client);
    await fireEvent.changeText(screen.getByLabelText('Month'), 'October');
    await fireEvent(screen.getByLabelText('Month'), 'blur');
    await act(async () => setUiLanguage('es'));
    try {
      expect(screen.getByTestId('age-month').props.value).toBe(monthNames('es')[9]);
    } finally {
      await act(async () => setUiLanguage('en'));
    }
  });

  test('a server refusal shows its message', async () => {
    const { client } = fakeClient(err('invalid_transition'));
    await render(
      <Age
        client={client}
        readSignal={async () => 'unknown'}
        onDone={jest.fn()}
        onIneligible={jest.fn()}
      />,
    );
    await fill('6', '1990');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText("That step isn't available right now.")).toBeTruthy();
  });
});
