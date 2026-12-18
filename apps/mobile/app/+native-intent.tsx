// Incoming links (K61). Expo Router calls this for each link that opens the
// app. A share link, or the same form on this build's own scheme, opens the
// screen for what it names; that screen asks the owning module, which decides
// what the caller may see, and the (app) layout keeps the route through the
// gate. Other links, such as sign-in's return, go on as they came.
import { LINK_DOMAIN, parseLink } from '@kv/kernel';
import Constants from 'expo-constants';

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  const scheme = Constants.expoConfig?.scheme;
  const appScheme = Array.isArray(scheme) ? scheme[0] : scheme;
  // A link may come as a path alone, without the link domain.
  const url = path.startsWith('/') ? `https://${LINK_DOMAIN}${path}` : path;
  const route = parseLink(url, appScheme);
  if (route) return route.path;
  // Only the link domain sends web links here; one that names nothing opens the app.
  return /^https?:/i.test(path) ? '/' : path;
}
