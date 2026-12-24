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
        'expect(hook.result.current.items).toEqual([]);',
      ],
      [4],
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

  test('leaves code that is not a test alone', async () => {
    const body = ['await view.unmount();', 'expect(screen.queryByText(x)).toBeNull();'];
    expect(await reported(body, 'packages/feedback/src/x.tsx')).toEqual([]);
  });
});
