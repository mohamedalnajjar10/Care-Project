import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';

// Keep E2E tests pointed at the isolated Docker development environment unless
// the caller explicitly provided DATABASE_URL in the process environment.
if (process.env.CI !== 'true' && !process.env.DATABASE_URL) {
  const examplePath = resolve(__dirname, '../../../.env.example');
  if (existsSync(examplePath)) {
    const defaults = parse(readFileSync(examplePath, 'utf8'));
    for (const [key, value] of Object.entries(defaults)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }
}
