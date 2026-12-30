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
    'The photos stay grey @ 5pm, or @5pm.',
    'https://joujordi.example.org/2026/12/an-article opens a white page',
    'I wrote to them after-lunch about a photo-album.',
    'The count says 1,234 likes and 555 comments.',
    'Naïve question 🙂',
    'It froze at 03-12-2026 15:04, and on 3.12.2026, 12/30/2026 9:05 and 2026/12/30.',
    'It said error 500 2026 times.',
    'The log says 1767139200 and 1767139200123',
    'https://www.youtube.com/watch?v=abc_123-x does not play',
    'facebook.com/events/123456789 opens a white page, x.com/news too',
    'The page took 312.4587 ms, it shows 200-3000 posts',
    'error 2147483647 in build 2026123001',
    'Stuck @home, and the icon@2x is blurry',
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
    '@_bayou wrote it',
    'ask @337tidoc',
    'linktr.ee/someperson',
    'facebook.com/groups/1/user/2',
    'someone @ gmail.com',
    'youtube.com/@someperson',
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
    `${a} - ${b} - ${c}`,
    `${a}\u2013${b}\u2013${c}`,
    `${a}\u2011${b}\u2011${c}`,
    `${a}/${b}/${c}`,
    `${a}-${b}-${c}x12`,
    `on 2026-12-30 I called ${a}.${b}.${c}`,
    // Full-width digits.
    `${a}-${b}-${c}`.replace(/\d/g, (d) => String.fromCharCode(0xff10 + Number(d))),
  ]);
});

Deno.test("the app's own codes and ids are refused", () => {
  all(true, [
    'my code is M-7F3A9',
    "my code is 'M-7F3A9'",
    'The code ABCDE-FGHJK says it is used up',
    'the code abcd2-fghjk does not work',
    'ABCD2FGHJK does not work',
    'ABCDE\u2013FGHJK is used up',
    'my code is M\u20117F3A9',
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
  all(true, ['josee here', 'JOSÉE'], { own: 'Josée', others: [] });
  all(true, ['tidoc337 here'], { own: 'TiDoc337', others: [] });
});

Deno.test('an own name that is also a word counts when it is written like a name', () => {
  const names = { own: 'Will', others: [] };
  all(
    true,
    [
      'My name is Will and it crashed',
      'my name is will',
      'Hello, Will here',
      'Will here. It crashed.',
      'It crashed.\nWill',
      'It crashed.\n- will',
      "I'm will",
      'thanks, will',
    ],
    names,
  );
  all(false, ['It will crash. Will you fix it?', 'the app will not open'], names);
  all(
    true,
    ["Rose can't log in.", 'It crashed. Rose', 'It crashed.\nRose, Lafayette', 'Rose posted twice'],
    { own: 'Rose', others: [] },
  );
  all(
    true,
    [
      "Mark can't log in.",
      'It crashed. Mark',
      'It crashed.\nMark, Lafayette',
      'Mark - it crashed',
      "Mark's photo",
    ],
    {
      own: 'Mark',
      others: [],
    },
  );
  all(false, ['Mark all as read does nothing', 'I’m-stuck here'], { own: 'Mark', others: [] });
  all(false, ["Don't see my photos", 'It crashed. Don’t know why'], {
    own: 'Don',
    others: ['Don'],
  });
  all(true, ["Don's photo is grey"], { own: null, others: ['Don'] });
  all(false, ['Mark-as-read does nothing', 'Mark "all as read"'], { own: 'Mark', others: [] });
  all(true, ['May cannot post'], { own: 'May', others: [] });
  all(false, ['It worked in May', 'Since May 5 it crashes', 'on 5 May', 'THE APP MAY NOT OPEN'], {
    own: 'May',
    others: [],
  });
  all(true, ["It's Elle, I can't post", 'It crashed. Elle'], { own: 'Elle', others: [] });
  all(true, ['🙂\nIt shows Rose\nTHE APP CRASHES OFTEN'], { own: 'Rose', others: [] });
  const short = { own: 'Jo Landry', others: [] };
  all(true, ['Jo here', "It's Jo, I can't post", 'My name is jo', 'Jo cannot post'], short);
  all(false, ['The jo button'], short);
  const page = { own: 'Rose Page', others: [] };
  all(true, ['Rose Page here', 'It crashed.\nrose page', 'Thanks.\nRose', 'My name is page'], page);
  all(false, ['The Home Page is blank', 'the page rose up the screen'], page);
});

Deno.test("another member's name is refused where they go by it in full", () => {
  const others = ['Odile Fontenot', 'Tijean', 'bayou_reader', 'Rose Marie', 'Jack Page', 'Will'];
  const names = { own: null, others };
  all(
    true,
    [
      "Odile Fontenot's post won't load",
      'odile  fontenot wrote to me',
      'I messaged Tijean and it failed',
      'Tijean’s photo',
      'posts by tijean are cut off',
      'posts by bayou_reader are cut off',
      'Rose Marie cannot post',
      'rose marie cannot post',
      'a photo by Jack Page',
      'I wrote to Will about it',
      'Will is missing from the list',
    ],
    names,
  );
  all(
    false,
    ['The Fontenot family recipe page is blank', 'Will it load? It will not.', 'a rose photo'],
    names,
  );
});

Deno.test('a member who goes by an everyday word stops no report', () => {
  all(
    false,
    [
      "The app doesn't open",
      'Nothing happens when I press it',
      'The calendar is empty',
      'the error says nothing',
    ],
    { own: null, others: ['doesn', 'Nothing', 'Calendar', 'isn', 'It'] },
  );
});

Deno.test('a member who goes by a word of the app stops no report', () => {
  const names = {
    own: null,
    others: ['Home', 'Kouri-Vini', 'Test User', 'News', 'the', 'Crash', '🙂', '', 'La'],
  };
  all(
    false,
    [
      'The Home tab, then News.',
      'Kouri-Vini is cut off',
      'I am a Test User',
      'La page',
      'the crash',
      '🙂',
    ],
    names,
  );
});

Deno.test('a long text without spaces takes no time', () => {
  const started = Date.now();
  for (const c of ['a', '1', '1-', '@', 'a@', 'A2', '2 ', '@1', '1.', 'x.com/'])
    says(c.repeat(Math.floor(10_000 / c.length)));
  assertEquals(Date.now() - started < 2_000, true);
});
