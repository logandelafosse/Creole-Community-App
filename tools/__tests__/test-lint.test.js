const path = require('node:path');
const { ESLint } = require('eslint');

const root = path.resolve(__dirname, '..', '..');
const RULE = 'tests/no-assert-after-unmount';
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: require('../../eslint.config.js'),
});

/** The lines of a test's body that the rule reports. */
async function reported(body, file = 'packages/feedback/src/__tests__/x.test.tsx') {
  const code = `test('x', async () => {\n${body.join('\n')}\n});\n`;
  const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
  return result.messages.filter((m) => m.ruleId === RULE).map((m) => m.line - 1);
}

describe('no-assert-after-unmount', () => {
  // The first two are from PR 265 before its review, the third from the mobile tests.
  test.each([
    [
      'result.current of an unmounted hook',
      [
        "const { result, unmount } = await renderHook(() => useQuota(client, 'a1'));",
        'await unmount();',
        'await act(() => late.resolve(quota(5)));',
        'expect(result.current).toBeNull();',
      ],
      [4],
    ],
    [
      'the screen after its only render is gone',
      [
        'const { view } = show();',
        'await (await view).unmount();',
        "await act(() => late.resolve(ok('M-9QRT2')));",
        "expect(screen.queryByText('M-9QRT2')).toBeNull();",
      ],
      [4],
    ],
    [
      'only the console',
      [
        "const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);",
        'const hook = await renderHook(() => useUrls(client));',
        'await hook.unmount();',
        "await act(async () => answer(ok([media('m1')])));",
        'expect(errors).not.toHaveBeenCalled();',
      ],
      [5],
    ],
    [
      'result.current even beside a check that can fail',
      [
        'const hook = await renderHook(() => useUrls(client));',
        'await hook.unmount();',
        'expect(save).toHaveBeenCalledTimes(1);',
        'expect(hook.result.current).toEqual([]);',
      ],
      [4],
    ],
    [
      'an unmount inside act',
      [
        'const hook = await renderHook(() => useUrls(client));',
        'await act(async () => hook.unmount());',
        'expect(hook.result.current).toBeNull();',
      ],
      [3],
    ],
  ])('reports %s', async (_name, body, lines) => {
    expect(await reported(body)).toEqual(lines);
  });

  test.each([
    [
      'the gate',
      [
        'const { unmount } = await renderHook(() => useQuota(client));',
        'await unmount();',
        'expect(await Promise.all(gate.outcomes)).toEqual([false]);',
        'expect(gate.applied).not.toHaveBeenCalled();',
      ],
    ],
    [
      'a second render',
      [
        'const first = await renderHook(() => useUrls(client));',
        'await first.unmount();',
        'const second = await renderHook(() => useUrls(client));',
        'expect(second.result.current).toBeNull();',
        'expect(errors).not.toHaveBeenCalled();',
      ],
    ],
    [
      'a second render through a helper of any name',
      [
        'sheet(create);',
        'screen.unmount();',
        'sheet(failed);',
        "expect(screen.getByText('Use at least 8 characters.')).toBeOnTheScreen();",
      ],
    ],
    [
      'the screen beside a check that can fail',
      [
        'await view.unmount();',
        "expect(screen.queryByText('Sent')).toBeNull();",
        'expect(onSent).not.toHaveBeenCalled();',
      ],
    ],
    [
      'the console beside a live check in waitFor',
      [
        "const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);",
        'const view = await render(<Screen />);',
        'await view.unmount();',
        'expect(errors).not.toHaveBeenCalled();',
        'await waitFor(() => expect(save).toHaveBeenCalledTimes(1));',
      ],
    ],
    [
      'the console beside a helper or a loop that checks',
      [
        "const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);",
        'const view = await render(<Screen />);',
        'await view.unmount();',
        'expect(errors).not.toHaveBeenCalled();',
        'for (const o of gate.outcomes) expect(await o).toBe(false);',
      ],
    ],
    [
      'a warning the code logs itself',
      [
        "const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);",
        'const view = await render(<Screen />);',
        'await view.unmount();',
        "expect(warn).toHaveBeenCalledWith('late');",
      ],
    ],
    [
      'the same name rendered again',
      [
        'let hook = await renderHook(() => useUrls(client));',
        'await hook.unmount();',
        'hook = await renderHook(() => useUrls(client));',
        'expect(hook.result.current).toBeNull();',
      ],
    ],
    [
      'a second render inside act',
      [
        'let view = await show();',
        'await view.unmount();',
        'await act(async () => { view = await show(); });',
        "expect(screen.getByText('Sent')).toBeOnTheScreen();",
      ],
    ],
    [
      'the screen while another tree is still up',
      [
        'const first = await render(<Badge />);',
        'await render(<List />);',
        'await first.unmount();',
        "expect(screen.getByText('Sent')).toBeOnTheScreen();",
      ],
    ],
    [
      'what the last result still does or holds',
      [
        'const hook = await renderHook(() => useSound(client));',
        'await hook.unmount();',
        'expect(await hook.result.current.refresh()).toBe(false);',
        'expect(hook.result.current()).toBe(false);',
        'expect(hook.result.current.current).toBe(false);',
        'expect(hook.result.current.player.release).toHaveBeenCalledTimes(1);',
      ],
    ],
    [
      'a mock the hook returned',
      [
        'const { result, unmount } = await renderHook(() => useStop());',
        'await unmount();',
        'expect(result.current).toHaveBeenCalledTimes(1);',
      ],
    ],
    [
      'a hook rendered again into the same names',
      [
        'let { result, unmount } = await renderHook(() => useUrls(client));',
        'await unmount();',
        '({ result, unmount } = await again());',
        'expect(result.current).toBeNull();',
      ],
    ],
    [
      'the console when a screen only opens and closes',
      [
        "const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);",
        'const view = await render(<List />);',
        'await view.unmount();',
        'expect(errors).not.toHaveBeenCalled();',
      ],
    ],
    [
      'a check before the unmount',
      [
        'const { result, unmount } = await renderHook(() => useQuota(client));',
        'expect(result.current).toBeNull();',
        'await unmount();',
      ],
    ],
  ])('allows %s', async (_name, body) => {
    expect(await reported(body)).toEqual([]);
  });

  test.each(['async () => { await render(<Header />); }', 'setup'])(
    'allows the screen when beforeEach(%s) renders a tree too',
    async (before) => {
      const file = 'packages/feedback/src/__tests__/x.test.tsx';
      const code = `beforeEach(${before});
test('x', async () => {
  const badge = await render(<Badge />);
  await badge.unmount();
  await act(() => late.resolve(1));
  expect(screen.getByText('Feed')).toBeOnTheScreen();
});
`;
      const [{ messages }] = await eslint.lintText(code, { filePath: path.join(root, file) });
      expect(messages.filter((m) => m.ruleId === RULE)).toEqual([]);
    },
  );

  test('leaves code that is not a test alone', async () => {
    const body = ['await view.unmount();', 'expect(screen.queryByText(x)).toBeNull();'];
    expect(await reported(body, 'packages/feedback/src/x.tsx')).toEqual([]);
  });
});
