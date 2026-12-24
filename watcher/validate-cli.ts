/** Usage: npx tsx watcher/validate-cli.ts docs/content.json — exits 1 if the file has problems. */
import { readFileSync } from 'node:fs';

import { validateContent } from './validate';

const file = process.argv[2] ?? 'docs/content.json';
const errors = validateContent(JSON.parse(readFileSync(file, 'utf8')));
if (errors.length) {
  console.error(`✗ ${file} has ${errors.length} problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`✓ ${file} is valid`);
