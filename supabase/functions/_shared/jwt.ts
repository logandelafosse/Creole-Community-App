// JWT pieces shared by the Apple and GitHub clients: base64url and PEM key
// bodies. WebCrypto does the signing; nothing here logs or holds a key.

const encoder = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const b64urlJson = (value: unknown): string => b64url(encoder.encode(JSON.stringify(value)));

/** The DER bytes of a PEM key; a secret pasted with literal `\n`s works too. */
export function pemBody(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem
    .replace(/\\n/g, '\n')
    .replace(/-----[A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
}
