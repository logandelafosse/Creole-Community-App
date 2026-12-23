// Path rules shared by agent scripts.

export const PRODUCTION_DIRS = ['apps/', 'packages/', 'supabase/'];

// Generated files never count toward the production line limit.
const GENERATED = [/(^|\/)database\.types\.ts$/, /(^|\/)package-lock\.json$/];

export function isGeneratedPath(file) {
  return GENERATED.some((re) => re.test(file));
}

// Tests count toward their own, higher limit, so a well-tested change is not
// the one that has to split.
export function isTestPath(file) {
  return (
    /(^|\/)__tests__\//.test(file) ||
    /\.test\.(ts|tsx|js|jsx|mjs|sql)$/.test(file) ||
    /_test\.ts$/.test(file) ||
    file.startsWith('supabase/tests/')
  );
}

export function isProductionPath(file) {
  return (
    PRODUCTION_DIRS.some((dir) => file.startsWith(dir)) &&
    !isGeneratedPath(file) &&
    !isTestPath(file)
  );
}

// Files whose changes can alter what a person sees on screen.
export function isUiPath(file) {
  if (isGeneratedPath(file) || /__tests__\//.test(file)) return false;
  return (
    /^apps\/[^/]+\/app\/.*\.(tsx|jsx)$/.test(file) ||
    /^packages\/ui\/src\/.*\.(tsx|ts)$/.test(file) ||
    /^packages\/[^/]+\/src\/components\/.*\.(tsx|jsx)$/.test(file) ||
    // Theme tokens, styles, app config, icons and images change every screen.
    /^packages\/ui\/tailwind\.config\.js$/.test(file) ||
    /^apps\/[^/]+\/src\/.*\.(tsx|jsx)$/.test(file) ||
    /^apps\/[^/]+\/(global\.css|tailwind\.config\.js|app\.config\.ts|app\.json)$/.test(file) ||
    /^apps\/[^/]+\/assets\//.test(file)
  );
}
