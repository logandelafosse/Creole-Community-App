// K105: the beta feedback form, the tester guide and the owner checklist.
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('beta feedback issue form', () => {
  const form = yaml.load(read('.github/ISSUE_TEMPLATE/beta-feedback.yml'));

  test('labels a report beta and bug', () => {
    expect(form.labels).toEqual(expect.arrayContaining(['beta', 'bug']));
    expect(form.name).toBeTruthy();
    expect(form.description).toBeTruthy();
  });

  test('asks what happened, the steps, the device, the app version and for a screenshot', () => {
    const ids = form.body.filter((b) => b.type !== 'markdown').map((b) => b.id);
    expect(ids).toEqual(
      expect.arrayContaining(['what-happened', 'steps', 'device', 'app-version', 'screenshot']),
    );
    const required = form.body.filter((b) => b.validations?.required).map((b) => b.id);
    expect(required).toEqual(expect.arrayContaining(['what-happened', 'device']));
    // Every field has a unique id and a label.
    expect(new Set(ids).size).toBe(ids.length);
    for (const b of form.body.filter((x) => x.type !== 'markdown')) {
      expect(b.attributes.label).toBeTruthy();
    }
  });

  test('warns that a public issue is public', () => {
    expect(JSON.stringify(form)).toMatch(/public/i);
  });
});

describe('beta docs', () => {
  test('the owner checklist links only to files and sections that exist', () => {
    const doc = read('docs/beta/README.md');
    const links = [...doc.matchAll(/\]\(((?:\.\.\/|\.\/)[^)#\s]+)(#[^)\s]+)?\)/g)];
    expect(links.length).toBeGreaterThan(5);
    for (const [, file, anchor] of links) {
      const target = path.join(root, 'docs/beta', file);
      expect(fs.existsSync(target)).toBe(true);
      if (anchor && target.endsWith('.md')) {
        const slugs = fs
          .readFileSync(target, 'utf8')
          .split('\n')
          .filter((l) => /^#{1,6} /.test(l))
          .map((l) =>
            l
              .replace(/^#+ /, '')
              .trim()
              .toLowerCase()
              .replace(/[^\w\- ]/g, '')
              .replace(/ /g, '-'),
          );
        expect(slugs).toContain(anchor.slice(1));
      }
    }
  });

  test('the tester guide is in English only and links to no real store page yet', () => {
    const guide = read('docs/beta/tester-guide.md');
    // Interface languages other than English ship later (AGENTS.md); no
    // translated text goes in the guide. The app's name, Nouzòt (Logan,
    // 2026-12-19), is a proper name, not a translation.
    expect(guide.replaceAll('Nouzòt', '')).toMatch(/^[\x20-\x7E\n]*$/);
    expect(guide).not.toMatch(/apps\.apple\.com|play\.google\.com\/store/);
    expect(guide).toMatch(/<TestFlight link>/);
    expect(guide).toMatch(/<Google Play link>/);
  });
});
