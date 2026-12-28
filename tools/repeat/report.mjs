// The issue text for a night in which a repeated test failed. No network.
//   node tools/repeat/report.mjs <folder with the results> <run-url>
import fs from 'node:fs';
import path from 'node:path';

import { reportText } from './results.js';

const [dir, runUrl] = process.argv.slice(2);
const files = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : [];
const results = files
  .filter((file) => path.basename(file) === 'results.json')
  .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
process.stdout.write(reportText(results, runUrl));
