// Removing photo files on the web: a picked, cropped or covered picture is a
// blob: object URL held by the page, so freeing it is revoking it. Nothing
// else is touched. No expo-file-system here: the web build must not import it.

/** Revokes each blob: URL; anything else is left. Best effort, never throws. */
export function discardPhotoFiles(uris: readonly (string | null | undefined)[]): void {
  for (const uri of new Set(uris)) {
    if (!uri?.startsWith('blob:')) continue;
    try {
      URL.revokeObjectURL(uri);
    } catch {
      // Already freed, or not this page's.
    }
  }
}
