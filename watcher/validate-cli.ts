/** Usage: npx tsx watcher/validate-cli.ts docs/content.json [--strict] — exits 1 if the file has problems. */
import { readFileSync } from 'node:fs';

import { validateContent } from './validate';

const file = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'docs/content.json';
const errors = validateContent(JSON.parse(readFileSync(file, 'utf8')), { strict: process.argv.includes('--strict') });
if (errors.length) {
  console.error(`✗ ${file} has ${errors.length} problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`✓ ${file} is valid`);
