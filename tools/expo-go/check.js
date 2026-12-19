#!/usr/bin/env node
/**
 * Expo Go guard. The app must run in Expo Go (owner's requirement), and Expo
 * Go only has the native modules its SDK ships, at fixed versions. This check
 * reads package-lock.json (what `npm ci` installs) and fails when a runtime
 * package with native code
 * - is not in Expo Go's list for the installed SDK
 *   (node_modules/expo/bundledNativeModules.json), or
 * - is installed at a version outside that list's range (what
 *   `npx expo install --check` reports), including a second, mismatched copy, or
 * - is on NOT_IN_EXPO_GO: listed by the SDK, but missing from Expo Go itself.
 * Each exception goes in allow-list.json with a reason. Dev-only packages are
 * skipped, and so is native code that comes with `expo` itself (the SDK that
 * Expo Go is built from) or with an allow-listed package.
 * Run: node tools/expo-go/check.js
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');

/** In the SDK's list, but not in the Expo Go app (with the source that says so). */
const NOT_IN_EXPO_GO = {
  'expo-dev-client': 'Development builds only (docs.expo.dev/develop/development-builds)',
  'expo-calendar':
    '"currently unsupported in Expo Go" (docs.expo.dev/versions/latest/sdk/calendar)',
};

const parse = (v) => {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v);
  return m ? m.slice(1, 4).map(Number) : null;
};

/** Whether `version` is in `range`: exact, ~x.y.z or ^x.y.z (the forms the SDK list uses). */
function satisfies(version, range) {
  const v = parse(version);
  const op = /^[~^]/.test(range) ? range[0] : '';
  const r = parse(range.slice(op.length));
  if (!v || !r) return false;
  const cmp = v[0] - r[0] || v[1] - r[1] || v[2] - r[2];
  if (cmp < 0) return false;
  if (op === '') return cmp === 0;
  if (op === '~') return v[0] === r[0] && v[1] === r[1];
  // ^: same leftmost non-zero part.
  if (r[0] > 0) return v[0] === r[0];
  if (r[1] > 0) return v[0] === 0 && v[1] === r[1];
  return v[0] === 0 && v[1] === 0 && v[2] === r[2];
}

/** Whether the installed package at `dir` has iOS or Android code. */
function isNative(dir) {
  const has = (p) => fs.existsSync(path.join(dir, p));
  if (has('expo-module.config.json')) {
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'expo-module.config.json'), 'utf8'));
    const platforms = config.platforms ?? ['ios', 'android'];
    return platforms.some((p) => ['ios', 'android', 'apple'].includes(p));
  }
  if (has('android/build.gradle') || has('android/build.gradle.kts')) return true;
  return fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith('.podspec'));
}

/** The package name of a lockfile path: the part after the last node_modules/. */
const nameOf = (key) => key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);

/** Every package name that `roots` depend on, directly or not (by name, nesting ignored). */
function dependencyClosure(lock, roots) {
  const deps = new Map();
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!key.includes('node_modules/')) continue;
    const name = nameOf(key);
    const more = Object.keys({ ...entry.dependencies, ...entry.optionalDependencies });
    deps.set(name, [...(deps.get(name) ?? []), ...more]);
  }
  const seen = new Set();
  const todo = [...roots];
  while (todo.length) {
    const name = todo.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    todo.push(...(deps.get(name) ?? []));
  }
  return seen;
}

/**
 * Problems for Expo Go, one line each; empty when the app can run there.
 * `lock`: package-lock.json; `bundled`: bundledNativeModules.json;
 * `allow`: allow-list entries; `native(key)`: whether that lockfile path is native code.
 */
function expoGoProblems({ lock, bundled, allow, native }) {
  const allowed = new Set(allow.map((a) => a.package));
  const comesWith = dependencyClosure(lock, ['expo', ...allowed]);
  const problems = [];
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!key.includes('node_modules/') || entry.dev || entry.link) continue;
    const name = nameOf(key);
    if (allowed.has(name) || !native(key)) continue;
    const range = bundled[name];
    if (NOT_IN_EXPO_GO[name]) {
      problems.push(`${name}: not in Expo Go: ${NOT_IN_EXPO_GO[name]}`);
    } else if (!range) {
      if (comesWith.has(name)) continue;
      problems.push(`${name}@${entry.version} (${key}): native code that is not in Expo Go's list`);
    } else if (!satisfies(entry.version, range)) {
      problems.push(`${name}@${entry.version} (${key}): Expo Go has ${range}`);
    }
  }
  const inLock = new Set(Object.keys(lock.packages).map(nameOf));
  for (const a of allow) {
    if (!a.reason || !a.reason.trim()) problems.push(`allow-list: ${a.package} has no reason`);
    if (!inLock.has(a.package)) problems.push(`allow-list: ${a.package} is no longer installed`);
  }
  return problems;
}

/** The check against this repo's lockfile and installed packages. */
function checkRepo(root = ROOT) {
  const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
  return expoGoProblems({
    lock: read('package-lock.json'),
    bundled: read('node_modules/expo/bundledNativeModules.json'),
    allow: read('tools/expo-go/allow-list.json'),
    native: (key) => isNative(path.join(root, key)),
  });
}

module.exports = { expoGoProblems, checkRepo, satisfies, NOT_IN_EXPO_GO };

if (require.main === module) {
  const problems = checkRepo();
  for (const p of problems) console.error(`expo-go: ${p}`);
  console.log(problems.length ? `expo-go: ${problems.length} problem(s)` : 'expo-go: ok');
  process.exit(problems.length ? 1 : 0);
}
