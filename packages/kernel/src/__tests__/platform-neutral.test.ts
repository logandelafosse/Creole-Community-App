import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// index.ts and everything it pulls in must run on web and in Node: no react-native.
describe('kernel entry', () => {
  it('has no react-native import outside native.ts', () => {
    const src = path.join(__dirname, '..');
    const files = readdirSync(src).filter((f) => /\.tsx?$/.test(f) && !f.startsWith('native.'));
    expect(files).toContain('index.ts');
    for (const f of files) {
      expect(readFileSync(path.join(src, f), 'utf8')).not.toMatch(/from ['"]react-native/);
    }
  });
});
