const path = require('node:path');
const { spawnSync } = require('node:child_process');

const lib = path.join(__dirname, '../local/photos-lib.mjs');

// photos-lib is ESM; run it in a child Node process and return the JSON result.
function run(body) {
  const code = `import * as m from ${JSON.stringify(lib)};
    // The start of a 300 by 200 JPEG: header, size, picture data.
    const plain = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 200, 1, 44, 1, 1, 0x11, 0,
      0xff, 0xda, 0, 2, 0xff, 0xd9]);
    process.stdout.write(JSON.stringify((() => { ${body} })()));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

describe('photo smoke test helpers', () => {
  it('reads the size of a photo with no metadata', () => {
    expect(run('return m.inspectJpeg(plain);')).toEqual({
      width: 300,
      height: 200,
      metadata: false,
    });
  });

  it('sees the metadata it adds, and still reads the size', () => {
    expect(run('return m.inspectJpeg(m.withPhoneMetadata(plain, 6));')).toEqual({
      width: 300,
      height: 200,
      metadata: true,
    });
  });

  it('sees a comment and a camera name left outside the header', () => {
    expect(
      run(`const comment = Buffer.concat([plain.subarray(0, 2), Buffer.from([0xff, 0xfe, 0, 3, 65]),
          plain.subarray(2)]);
        const after = Buffer.concat([plain, Buffer.from(m.CAMERA)]);
        return [m.inspectJpeg(comment).metadata, m.inspectJpeg(after).metadata];`),
    ).toEqual([true, true]);
  });

  it('refuses a file that is no JPEG', () => {
    expect(() => run("return m.inspectJpeg(Buffer.from('no photo'));")).toThrow('Not a JPEG file');
  });

  it('tells uploads from links and downloads', () => {
    const base = 'http://127.0.0.1:54321/storage/v1/object';
    expect(
      run(`return [['POST', '${base}/posts/a/b/feed.jpg'], ['GET', '${base}/posts/a/b/feed.jpg'],
        ['POST', '${base}/sign/posts']].map(([how, url]) => m.uploadOf(how, url));`),
    ).toEqual([{ bucket: 'posts', id: 'b', file: 'feed.jpg' }, null, null]);
  });
});
