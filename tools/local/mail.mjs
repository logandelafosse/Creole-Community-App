// Reads the sign-in code that the local stack emailed to an address.
const MAIL = process.env.LOCAL_MAIL_URL ?? 'http://127.0.0.1:54324';

async function json(url) {
  const res = await fetch(url);
  return res.ok ? res.json() : null;
}

/** The newest six-digit code for `email`; waits up to 30 seconds for it. */
// The local stack's mail catcher is Mailpit on current CLIs, Inbucket on older ones.
export async function readCode(email) {
  for (let i = 0; i < 30; i += 1) {
    const found = await json(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const id = found?.messages?.[0]?.ID;
    if (id) {
      const msg = await json(`${MAIL}/api/v1/message/${id}`);
      const code = /\b(\d{6})\b/.exec(`${msg?.Text ?? ''} ${msg?.HTML ?? ''}`)?.[1];
      if (code) return code;
    }
    const box = email.split('@')[0];
    const list = await json(`${MAIL}/api/v1/mailbox/${box}`);
    if (Array.isArray(list) && list.length > 0) {
      const msg = await json(`${MAIL}/api/v1/mailbox/${box}/${list[list.length - 1].id}`);
      const code = /\b(\d{6})\b/.exec(`${msg?.body?.text ?? ''} ${msg?.body?.html ?? ''}`)?.[1];
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`No sign-in email for ${email} at ${MAIL}`);
}
