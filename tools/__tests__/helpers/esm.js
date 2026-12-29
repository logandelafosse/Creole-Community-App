const { spawnSync } = require('node:child_process');

/**
 * Calls the function `fn` that the ES module at the absolute path `file` exports, in a child Node
 * process, because Jest can't load an .mjs file itself. The arguments and the result travel as
 * JSON. Throws what the child printed when it fails, also when `fn` returns undefined.
 *
 * - `undefinedAsNull`: a function that returns undefined gives null instead.
 * - `outcome`: gives `{ ok: <the result> }`, or `{ error: <the message> }` when `fn` throws.
 *   An undefined result leaves `ok` out.
 */
exports.callEsm = (file, fn, args, { undefinedAsNull = false, outcome = false } = {}) => {
  const result = `m[${JSON.stringify(fn)}](...${JSON.stringify(args)})`;
  const print = outcome
    ? `try { print({ ok: ${result} }); } catch (e) { print({ error: e.message }); }`
    : `print(${result}${undefinedAsNull ? ' ?? null' : ''});`;
  const code = `import * as m from ${JSON.stringify(file)};
    const print = (value) => process.stdout.write(JSON.stringify(value));
    ${print}`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
};
