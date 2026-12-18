// Kernel: React Native entry (module-owned components).
import { Platform, Share } from 'react-native';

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
