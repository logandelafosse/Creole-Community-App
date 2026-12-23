// Removing photo files this app made on the phone (a pick's copy, a crop, a
// covered screenshot) once nothing needs them. Only files under the app's own
// cache or document directory go: anything else, such as a picker's original
// in the photo library or a content: address, is never this app's to delete.
// The web build has its own file (files.web.ts), without expo-file-system.
import { File, Paths } from 'expo-file-system';

/** The app's own directories, as file: URIs ending in "/"; none when they can't be read. */
function ownDirectories(): string[] {
  try {
    return [Paths.cache.uri, Paths.document.uri].map((d) => (d.endsWith('/') ? d : `${d}/`));
  } catch {
    return [];
  }
}

/** Whether uri is a file inside one of dirs, with no step back out of it. */
export function isOwnFile(uri: string, dirs: readonly string[]): boolean {
  let path: string;
  try {
    path = decodeURIComponent(uri);
  } catch {
    return false;
  }
  if (path.split(/[/\\]/).some((part) => part === '..' || part === '.')) return false;
  return dirs.some((dir) => dir !== '/' && uri.startsWith(dir) && uri.length > dir.length);
}

/**
 * Deletes each local photo file this app made, best effort: a file already
 * gone, or one that can't be deleted, is left without an error.
 */
export function discardPhotoFiles(uris: readonly (string | null | undefined)[]): void {
  const dirs = ownDirectories();
  for (const uri of new Set(uris)) {
    if (!uri || !isOwnFile(uri, dirs)) continue;
    try {
      const file = new File(uri);
      if (file.exists) file.delete();
    } catch {
      // Left behind: the system clears the cache directory in time.
    }
  }
}
