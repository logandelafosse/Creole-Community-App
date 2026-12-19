import fs from 'node:fs';
import path from 'node:path';

// K105: the store upload settings in eas.json. Account values (Apple ID, team
// ID, App Store Connect app ID, Google service account key) are the owner's and
// stay out of the repo until he has them; see docs/beta/README.md.
const appDir = path.resolve(__dirname, '..');
const eas = JSON.parse(fs.readFileSync(path.join(appDir, 'eas.json'), 'utf8'));

describe('eas.json submit profiles', () => {
  test('there is a production submit profile, and each submit profile matches a build profile', () => {
    expect(eas.submit.production).toBeDefined();
    for (const name of Object.keys(eas.submit)) {
      expect(Object.keys(eas.build)).toContain(name);
    }
  });

  test('Android uploads to internal testing as a draft', () => {
    // A first upload to an app that is still a draft in Play Console must be a
    // draft release; the owner rolls it out to testers in Play Console.
    expect(eas.submit.production.android).toEqual({ track: 'internal', releaseStatus: 'draft' });
  });

  test('iOS names no account value until the owner adds his App Store Connect app ID', () => {
    const ios = eas.submit.production.ios ?? {};
    const allowed = ['ascAppId', 'groups'];
    for (const key of Object.keys(ios)) expect(allowed).toContain(key);
    // The App Store Connect app ID is a number (App Information, Apple ID).
    if ('ascAppId' in ios) expect(ios.ascAppId).toMatch(/^\d+$/);
  });

  test('no key file paths or credentials are named in the repo', () => {
    const text = JSON.stringify(eas.submit);
    for (const key of [
      'serviceAccountKeyPath',
      'ascApiKeyPath',
      'ascApiKeyId',
      'ascApiKeyIssuerId',
      'appleId',
      'appleTeamId',
    ]) {
      expect(text).not.toContain(`"${key}"`);
    }
  });
});
