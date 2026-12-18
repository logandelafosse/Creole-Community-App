// Kernel: React Native entry (module-owned components).
import { Linking, Platform, Share } from 'react-native';

import { shareOnWeb, type ShareOutcome } from './links';
import { err, ok, type Result } from './result';

/**
 * Opens the phone's share sheet with a link. On the web: the browser's share
 * sheet where it has one, else the link is copied (`copied`, so the screen
 * can say so). `share_failed` when neither works.
 */
export async function shareUrl(url: string): Promise<Result<ShareOutcome>> {
  try {
    if (Platform.OS === 'web') return ok(await shareOnWeb(url));
    // iOS shares a url as a link; Android shares text only.
    const res = await Share.share(Platform.OS === 'ios' ? { url } : { message: url });
    return ok(res.action === Share.dismissedAction ? 'dismissed' : 'shared');
  } catch {
    return err('share_failed');
  }
}

type WebWindow = { open?: (url: string, target: string, features: string) => unknown };

/**
 * Opens a web link outside the app: in the phone's default browser
 * (Linking.openURL), never a browser view inside the app. On the web: a new
 * tab with no link back to the app. `invalid` for anything but an http(s)
 * link; `open_failed` when it can't be opened.
 */
export async function openExternal(url: string): Promise<Result<void>> {
  if (!/^https?:\/\/\S+$/i.test(url)) return err('invalid');
  try {
    if (Platform.OS === 'web') {
      const web = (globalThis as { window?: WebWindow }).window;
      if (!web?.open) return err('open_failed');
      // With noopener the new tab is not returned, so null is not a failure.
      web.open(url, '_blank', 'noopener');
    } else {
      await Linking.openURL(url);
    }
    return ok(undefined);
  } catch {
    return err('open_failed');
  }
}
