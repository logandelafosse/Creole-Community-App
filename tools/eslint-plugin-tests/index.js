/**
 * Local ESLint plugin for assertions that can't fail.
 *
 * - tests/no-assert-after-unmount: after unmount React never renders again, so `result.current` and
 *   the screen keep their last value whatever the code does, and React no longer logs a late
 *   setState. A test that only checks those passes with its guard removed. Watch the request gate
 *   instead: watchGate() in tools/jest/watchGate.ts.
 */

const MESSAGE =
  'Nothing renders after unmount, so this can not fail. Check what the late result did: ' +
  'watchGate() in tools/jest/watchGate.ts, or what the next render shows.';

// A call that puts a tree on the screen.
const RENDERS = /\b(render\w*|show\w*|mount\w*|open\w*|setup\w*)\(/;
const QUERY = /^(query|get|toJSON)/;
const isTest = /(^|[/\\])__tests__[/\\]|\.test\.[jt]sx?$/;

const bare = (node) =>
  /^(Await|Chain)Expression$/.test(node?.type) ? bare(node.argument ?? node.expression) : node;
const calleeName = (node) => {
  const callee = bare(node)?.callee;
  return callee?.type === 'Identifier' ? callee.name : callee?.property?.name;
};

/** `(await hook).result.current?.a` → ['hook', 'result', 'current', 'a']; [] with a call in it. */
function chain(node) {
  const path = [];
  let at = bare(node);
  while (at?.type === 'MemberExpression') {
    path.unshift(at.computed ? '[]' : at.property.name);
    at = bare(at.object);
  }
  return at?.type === 'Identifier' ? [at.name, ...path] : [];
}

/** { value, matcher } of `expect(value).not.toBe(...)`, or null for any other statement. */
function expectation(statement) {
  const call = bare(statement.expression);
  let node = call?.callee;
  const matcher = [];
  while (node?.type === 'MemberExpression') {
    matcher.unshift(node.property.name);
    node = node.object;
  }
  const isExpect = node?.type === 'CallExpression' && calleeName(node) === 'expect';
  return isExpect ? { value: bare(node.arguments[0]), matcher: matcher.join('.') } : null;
}

const noAssertAfterUnmount = {
  meta: { type: 'problem', schema: [], messages: { dead: MESSAGE } },
  create(context) {
    if (!isTest.test(context.filename)) return {};
    const text = (node) => context.sourceCode.getText(node);
    const report = (node) => context.report({ node, messageId: 'dead' });

    /** The variables the block renders into or spies with, by name. */
    function declared(block) {
      const names = { hooks: new Map(), spies: new Set(['console.error']) };
      for (const statement of block.body) {
        if (statement.type !== 'VariableDeclaration') continue;
        for (const { id, init } of statement.declarations) {
          if (id.type === 'Identifier' && /^jest\s*\.spyOn\(console, 'error'\)/.test(text(init))) {
            names.spies.add(id.name);
          }
          if (calleeName(init) !== 'renderHook') continue;
          if (id.type === 'Identifier') names.hooks.set(id.name, [id.name, 'result']);
          if (id.type !== 'ObjectPattern') continue;
          const local = (key) => id.properties.find((p) => p.key?.name === key)?.value?.name;
          if (local('unmount') && local('result')) {
            names.hooks.set(local('unmount'), [local('result')]);
          }
        }
      }
      return names;
    }

    /** Whose unmount this statement calls: 'hook' for `await hook.unmount()`, also in act(). */
    function unmounted(statement) {
      let call = bare(statement.expression);
      if (calleeName(call) === 'act') {
        const { body } = call.arguments[0] ?? {};
        const only = body?.type === 'BlockStatement' ? body.body : [{ expression: body }];
        call = only.length === 1 ? bare(only[0].expression) : null;
      }
      if (call?.type !== 'CallExpression' || calleeName(call) !== 'unmount') return null;
      return call.callee.type === 'Identifier' ? 'unmount' : (chain(call.callee)[0] ?? 'view');
    }

    /** Exactly result.current of an unmounted hook: a ref, a mock or a call in it can still change. */
    const readsFrozen = ({ value, matcher }, frozen) =>
      !/toHaveBeen|toHaveReturned/.test(matcher) &&
      [...frozen.values()].some((result) => chain(value).join() === [...result, 'current'].join());

    let rendersFirst = false; // A beforeEach has a tree up before each test.

    return {
      CallExpression(node) {
        if (!/^before(Each|All)$/.test(calleeName(node))) return;
        rendersFirst ||= RENDERS.test(`${text(node.arguments[0])}(`); // Also beforeEach(setup).
      },
      BlockStatement(block) {
        const { hooks, spies } = declared(block);
        const frozen = new Map(); // The hook's name → the path of its result.
        // The screen and React's console errors, when they are all the test checks after its only
        // tree is gone. Any statement this doesn't know may render or check something, so then it
        // reports none of them.
        let idle = null;
        let unsure = false;
        let late = false; // Something finished after the unmount.
        let trees = rendersFirst ? 1 : 0;
        for (const statement of block.body) {
          const source = text(statement);
          const owner = unmounted(statement);
          if (owner) {
            const result = hooks.get(owner);
            if (result) frozen.set(owner, result);
            if (trees === 1) idle = [];
            else unsure = true;
            trees -= 1;
            continue;
          }
          trees += source.match(new RegExp(RENDERS, 'g'))?.length ?? 0;
          if (source.includes('renderHook(')) frozen.clear();
          for (const name of frozen.keys()) {
            if (new RegExp(`\\b${name}\\b[\\s\\w,:}]*=[^=>]`).test(source)) frozen.delete(name);
          }
          const check = expectation(statement);
          if (check && readsFrozen(check, frozen)) {
            report(check.value);
          } else if (check) {
            const { value, matcher } = check;
            const onScreen =
              value?.type === 'CallExpression' &&
              chain(value.callee)[0] === 'screen' &&
              QUERY.test(calleeName(value));
            const onConsole =
              spies.has(chain(value).join('.')) && matcher === 'not.toHaveBeenCalled';
            if (onScreen || onConsole) idle?.push(value);
            else unsure ||= idle !== null;
          } else if (idle) {
            const quiet = /^(act|resolve|reject|mock\w*|restoreAllMocks)$/;
            unsure ||=
              !quiet.test(calleeName(statement.expression)) ||
              /[^=!]=[^=>]|\bexpect\(/.test(source) ||
              RENDERS.test(source);
            late ||= /^(act|resolve|reject)$/.test(calleeName(statement.expression));
          }
        }
        if (late && !unsure) idle?.forEach(report);
      },
    };
  },
};

module.exports = { rules: { 'no-assert-after-unmount': noAssertAfterUnmount } };
