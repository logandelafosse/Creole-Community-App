// The preview of the composer's link (K48): asked for when the link field is
// left, and by Post when it wasn't. Each link is asked about once while the
// composer is open: a second ask gets the first one's answer.
import { unfurlLink, validatePost, type UnfurledLink } from '@kv/content';
import { useRequestGate, type Client } from '@kv/kernel';
import { useRef, useState } from 'react';

/** The longest Post waits for a preview. The post goes out without it after that. */
export const PREVIEW_WAIT_MS = 2000;

/** What `answer` gives within `ms`, or null. */
function within<T>(answer: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    void answer.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

export function useLinkPreview(client: Client | null) {
  const gate = useRequestGate(client);
  const [preview, setPreview] = useState<UnfurledLink | null>(null);
  const answers = useRef(new Map<string, UnfurledLink | null>());

  /** The preview of `link`, or null when it has none; shown once it is here. */
  function ask(link: string): Promise<UnfurledLink | null> {
    const url = link.trim();
    if (!client || !url || validatePost({ text: '', link: url, photoCount: 0 }).link) {
      return Promise.resolve(null);
    }
    const read = async () => {
      if (!answers.current.has(url)) {
        const res = await unfurlLink(client, url);
        // A link with no preview still goes with the post.
        answers.current.set(url, res.ok ? res.value : null);
      }
      return answers.current.get(url) ?? null;
    };
    const answer = gate.shared(url, read);
    // Only the newest link's preview is shown: an older, slower one is dropped.
    void gate.latest('preview', () => answer, setPreview);
    return answer;
  }

  /** The address to send `link` as: the one its title is kept under, once known. */
  async function addressOf(link: string): Promise<string | null> {
    const url = link.trim();
    const found = await within(ask(url), PREVIEW_WAIT_MS);
    const address = found?.address;
    if (address && !validatePost({ text: '', link: address, photoCount: 0 }).link) return address;
    return url || null;
  }

  return { preview, ask, addressOf };
}
