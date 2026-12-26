import { makeRenderMessage, PUSH_TYPES } from '../render';
import { renderMessage } from '../index';

const catalogs = {
  en: {
    push: {
      someone: 'Someone',
      new_follower: { title: 'New follower', body: '{{name}} followed you.' },
      join_request: { title: 'Join request', body: '{{name}} asked to join {{group}}.' },
    },
  },
  fr: { push: { new_follower: { title: 'FR title', body: 'FR {{name}}' } } },
  lou: {},
};

describe('renderMessage', () => {
  it('renders a type in English with its params', () => {
    const render = makeRenderMessage(catalogs, {});
    expect(render('en', 'join_request', { name: 'Ana', group: 'Fiddlers' })).toEqual({
      title: 'Join request',
      body: 'Ana asked to join Fiddlers.',
    });
  });

  it('uses fr or lou text only for a checked key, else English', () => {
    expect(makeRenderMessage(catalogs, {})('fr', 'new_follower', { name: 'Ana' })).toEqual({
      title: 'New follower',
      body: 'Ana followed you.',
    });
    const checked = { fr: ['push.new_follower.title', 'push.new_follower.body'] };
    expect(makeRenderMessage(catalogs, checked)('fr', 'new_follower', { name: 'Ana' })).toEqual({
      title: 'FR title',
      body: 'FR Ana',
    });
    expect(
      makeRenderMessage(catalogs, checked)('lou', 'new_follower', { name: 'Ana' })?.title,
    ).toBe('New follower');
  });

  it('falls back to English for an unknown or missing language', () => {
    const render = makeRenderMessage(catalogs, {});
    expect(render(null, 'new_follower', { name: 'Ana' })?.title).toBe('New follower');
    expect(render('de', 'new_follower', { name: 'Ana' })?.title).toBe('New follower');
  });

  it('gives English for Spanish, which has no checked text', () => {
    const english = renderMessage('en', 'new_follower', { name: 'Ana' });
    expect(renderMessage('es', 'new_follower', { name: 'Ana' })).toEqual(english);
    expect(
      makeRenderMessage({ ...catalogs, es: {} }, {})('es', 'new_follower', { name: 'Ana' }),
    ).toEqual({
      title: 'New follower',
      body: 'Ana followed you.',
    });
  });

  it('names someone when the actor is gone', () => {
    const render = makeRenderMessage(catalogs, {});
    expect(render('en', 'new_follower', {})?.body).toBe('Someone followed you.');
  });

  it('gives null when any other name the text needs is missing, so no push has a gap', () => {
    const render = makeRenderMessage(catalogs, {});
    expect(render('en', 'join_request', { name: 'Ana' })).toBeNull();
    expect(render('en', 'join_request', { name: 'Ana', group: '' })).toBeNull();
  });

  it('gives null for a type with no push text', () => {
    expect(makeRenderMessage(catalogs, {})('en', 'no_such_type', {})).toBeNull();
    expect(makeRenderMessage(catalogs, {})('en', 'constructor', {})).toBeNull();
  });

  it('has English text for every push type in the shipped catalog', () => {
    for (const type of PUSH_TYPES) {
      const text = renderMessage('en', type, { name: 'Ana', group: 'Fiddlers' });
      expect(text?.title).toBeTruthy();
      expect(text?.body).toBeTruthy();
      expect(text?.body).not.toMatch(/\{\{/);
    }
  });

  it('says only that there is a decision, since others can read a lock screen', () => {
    expect(renderMessage('en', 'warning', {})).toEqual({
      title: 'A note from the moderators',
      body: 'Open the app to read it.',
    });
    expect(renderMessage('en', 'content_hidden', {})).toEqual({
      title: 'About something you shared',
      body: 'Open the app to read more.',
    });
    expect(renderMessage('en', 'join_answer', { group: 'Fiddlers' })?.body).toBe(
      "There's an answer to your request to join Fiddlers.",
    );
  });

  it('never puts message text in a message push (the preview rule)', () => {
    const text = renderMessage('en', 'new_message', { name: 'Ana', text: 'Secret words' });
    expect(JSON.stringify(text)).not.toContain('Secret words');
  });
});
