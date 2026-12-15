// Path rules shared by agent scripts.

export const PRODUCTION_DIRS = ['apps/', 'packages/', 'supabase/'];

// Generated files never count toward the production line limit.
const GENERATED = [/(^|\/)database\.types\.ts$/, /(^|\/)package-lock\.json$/];

export function isGeneratedPath(file) {
  return GENERATED.some((re) => re.test(file));
}

export function isProductionPath(file) {
  return PRODUCTION_DIRS.some((dir) => file.startsWith(dir)) && !isGeneratedPath(file);
}

// Files whose changes can alter what a person sees on screen.
export function isUiPath(file) {
  if (isGeneratedPath(file) || /__tests__\//.test(file)) return false;
  return (
    /^apps\/[^/]+\/app\/.*\.(tsx|jsx)$/.test(file) ||
    /^packages\/ui\/src\/.*\.(tsx|ts)$/.test(file) ||
    /^packages\/[^/]+\/src\/components\/.*\.(tsx|jsx)$/.test(file)
  );
}
