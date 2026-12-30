import { assertEquals } from '@std/assert';
import { identifies, type Names, NO_NAMES } from './identity.ts';

// Everyone here is made up. Addresses and numbers are put together at run time.
const at = (name: string, host: string) => [name, host].join('@');
const says = (text: string, names: Names = NO_NAMES) => identifies(text, names);

function all(want: boolean, texts: readonly string[], names: Names = NO_NAMES) {
  for (const text of texts) assertEquals(says(text, names), want, text);
}

Deno.test('ordinary reports pass, dates, versions and errors included', () => {
  all(false, [
    'The messages screen is blank after I open a chat.',
    'It crashed twice on 2026-12-30 15:04, then again at 9:12.',
    'Version 1.0.0 (42) on Android 15. Error 500 after 10 000 posts!',
    'Kouri-Vini text is cut off on the Home tab.',
    'Les photos restent grises. Ça arrive @ 5pm, or @5pm.',
    'https://joujordi.example.org/2026/12/an-article opens a white page',
    'I wrote to them after-lunch about a photo-album.',
    'The count says 1,234 likes and 555 comments.',
    'mèsi 🙂',
  ]);
});

Deno.test('an email address, an @name or a profile is refused', () => {
  all(true, [
    `Write to me at ${at('someone', 'example.org')} please`,
    `(${at('some.one+app', 'mail.example.co.uk')})`,
    `invisible: some\u200bone${at('', 'example.org')}`,
    'I am @bayou_reader on there',
    'see facebook.com/some.person',
    'https://www.instagram.com/someperson/ has the video',
    'https://www.linkedin.com/in/some-person',
    'wa.me/15555550123',
  ]);
});

Deno.test('a phone number is refused, however it is written', () => {
  const [a, b, c] = ['337', '555', '0142'];
  all(true, [
    `Call ${a}-${b}-${c}`,
    `Call (${a}) ${b}-${c}.`,
    `Text ${a}${b}${c}`,
    `+1 ${a} ${b} ${c}`,
    `${b}-${c} is my number`,
    '06 12 34 56 78',
    '+33 6 12 34 56 78',
    // Full-width digits.
    `${a}-${b}-${c}`.replace(/\d/g, (d) => String.fromCharCode(0xff10 + Number(d))),
  ]);
});

Deno.test("the app's own codes and ids are refused", () => {
  all(true, [
    'my code is M-7F3A9',
    'The code ABCDE-FGHJK says it is used up',
    'the code abcd2-fghjk does not work',
    'ABCD2FGHJK does not work',
    'nouzot.app/actor/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d is empty',
  ]);
});

Deno.test("the writer's own name is refused, in full or one part of it", () => {
  const names = { own: 'Marguerite Thibodeaux-Roy', others: [] };
  all(
    true,
    [
      'This is Marguerite Thibodeaux-Roy.',
      "it's marguerite, I can't post",
      'MARGUERITE here',
      'Thibodeaux’s photo is grey',
      'Roy',
    ],
    names,
  );
  all(false, ['The screen is blank.', 'I like royalty and margaritas.'], names);
  // Accents and case don't hide it.
  all(true, ['josee ne marche pas', 'JOSÉE'], { own: 'Josée', others: [] });
  all(true, ['tidoc337 here'], { own: 'TiDoc337', others: [] });
});

Deno.test('an own name that is also a word counts when it is written like a name', () => {
  const names = { own: 'Will', others: [] };
  all(true, ['My name is Will and it crashed', 'Hello, Will here'], names);
  all(false, ['It will crash. Will you fix it?', 'the app will not open'], names);
});

Deno.test("another member's name is refused where they go by it in full", () => {
  const names = { own: null, others: ['Odile Fontenot', 'Tijean', 'bayou_reader', 'Sunshine'] };
  all(
    true,
    [
      "Odile Fontenot's post won't load",
      'odile  fontenot wrote to me',
      'I messaged Tijean and it failed',
      'Tijean’s photo',
      'posts by bayou_reader are cut off',
    ],
    names,
  );
  all(false, ['I read this in the sunshine', 'The Fontenot family recipe page is blank'], names);
});

Deno.test('a member who goes by a word of the app stops no report', () => {
  const names = { own: null, others: ['Home', 'Kouri-Vini', 'Test User', 'News', '🙂', '', 'La'] };
  all(
    false,
    ['The Home tab, then News.', 'Kouri-Vini is cut off', 'I am a Test User', 'La page', '🙂'],
    names,
  );
});

Deno.test('a long text without spaces takes no time', () => {
  const started = Date.now();
  for (const c of ['a', '1', '1-', '@', 'a@', 'A2']) says(c.repeat(10_000 / c.length));
  assertEquals(Date.now() - started < 2_000, true);
});
