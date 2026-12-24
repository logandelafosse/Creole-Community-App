/**
 * Local ESLint plugin for assertions that can't fail.
 *
 * - tests/no-assert-after-unmount: after unmount React never renders again, so `result.current` and
 *   the screen keep their last value whatever the code does, and React no longer logs a late
 *   setState. A test that only checks those passes with its guard removed. Watch the request gate
 *   instead: watchGate() in tools/jest/watchGate.ts.
 */

// Calls between an unmount and a check that render nothing new. Any other helper might.
const NO_RENDER = /^(act|waitFor|expect|ok|err|clear\w*|flush\w*)$/;
const QUERY = /^(query|get|toJSON)/;

const MESSAGE =
  'Nothing renders after unmount, so this can not fail. Check what the late result did: ' +
  'watchGate() in tools/jest/watchGate.ts, or what the next render shows.';

const unwrap = (node) => (node?.type === 'AwaitExpression' ? node.argument : node);
const calleeName = (node) => {
  const callee = unwrap(node)?.callee;
  return callee?.type === 'Identifier' ? callee.name : callee?.property?.name;
};

/** `result.current.a` → { root: 'result', path: ['current', 'a'] }; null when a call is in it. */
function chain(node) {
  const path = [];
  while (node?.type === 'MemberExpression') {
    path.unshift(node.computed ? '[]' : node.property.name);
    node = node.object;
  }
  return node?.type === 'Identifier' ? { root: node.name, path } : null;
}

/** The value in `expect(value)` at the start of `expect(value).not.toBe(...)`, or undefined. */
function expected(statement) {
  let node = unwrap(statement.type === 'ExpressionStatement' ? statement.expression : null);
  while (node) {
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
      return node.callee.name === 'expect' ? node.arguments[0] : undefined;
    }
    node = node.type === 'CallExpression' ? node.callee : node.object;
  }
  return undefined;
}

const isTest = /(^|[/\\])__tests__[/\\]|\.test\.[jt]sx?$/;

const noAssertAfterUnmount = {
  meta: { type: 'problem', schema: [], messages: { dead: MESSAGE } },
  create(context) {
    if (!isTest.test(context.filename)) return {};
    const { sourceCode } = context;

    /** Whether the statement may render: it calls a plain function that isn't known not to. */
    const mayRender = (statement) =>
      // In act() the calls are the test's own answers, so only a render by name counts.
      calleeName(statement.expression) === 'act'
        ? /\b(re)?render\w*\(/.test(sourceCode.getText(statement))
        : sourceCode
            .getTokens(statement)
            .some(
              (t, i, all) =>
                t.type === 'Identifier' &&
                all[i + 1]?.value === '(' &&
                all[i - 1]?.value !== '.' &&
                !NO_RENDER.test(t.value),
            );

    return {
      BlockStatement(block) {
        const hooks = new Map(); // The name that unmounts → the hook result it freezes.
        const consoleSpies = new Set();
        const frozen = new Set();
        let unmounted = false;
        let checks = []; // { node, dead } for each expect since the unmount.
        const flush = () => {
          // Beside a check that can fail, a console or screen check does no harm.
          if (checks.length && checks.every((c) => c.dead)) {
            for (const { node, reported } of checks) {
              if (!reported) context.report({ node, messageId: 'dead' });
            }
          }
          checks = [];
        };

        for (const statement of block.body) {
          if (statement.type === 'VariableDeclaration') {
            for (const { id, init } of statement.declarations) {
              const made = unwrap(init);
              if (made?.type !== 'CallExpression') continue;
              if (calleeName(made) === 'renderHook') {
                if (id.type === 'Identifier') hooks.set(id.name, `${id.name}.result`);
                else if (id.type === 'ObjectPattern') {
                  const local = (key) =>
                    id.properties.find((p) => p.key?.name === key)?.value?.name;
                  if (local('unmount') && local('result')) {
                    hooks.set(local('unmount'), local('result'));
                  }
                }
              }
              if (/spyOn\(\s*console\b/.test(sourceCode.getText(made)) && id.name) {
                consoleSpies.add(id.name);
              }
            }
          }
          const call =
            statement.type === 'ExpressionStatement' ? unwrap(statement.expression) : null;
          if (call?.type === 'CallExpression' && calleeName(call) === 'unmount') {
            flush();
            unmounted = true;
            const owner =
              call.callee.type === 'Identifier' ? call.callee.name : chain(call.callee)?.root;
            if (hooks.has(owner)) frozen.add(hooks.get(owner));
            continue;
          }
          const value = expected(statement);
          const read = value && chain(value);
          const name = read ? [read.root, ...read.path].join('.') : '';
          if ([...frozen].some((f) => `${name}.`.startsWith(`${f}.current.`))) {
            context.report({ node: value, messageId: 'dead' });
            if (unmounted) checks.push({ node: value, dead: true, reported: true });
            continue;
          }
          if (!unmounted) continue;
          if (!value) {
            if (mayRender(statement)) {
              flush();
              unmounted = false;
            }
            continue;
          }
          const onScreen =
            value.type === 'CallExpression' &&
            chain(value.callee)?.root === 'screen' &&
            QUERY.test(calleeName(value) ?? '');
          const onConsole = read?.path.length === 0 && consoleSpies.has(read.root);
          checks.push({ node: value, dead: onScreen || onConsole });
        }
        flush();
      },
    };
  },
};

module.exports = { rules: { 'no-assert-after-unmount': noAssertAfterUnmount } };
