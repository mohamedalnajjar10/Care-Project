const { spawnSync } = require('node:child_process');
const { constants, copyFileSync, existsSync } = require('node:fs');
const { config } = require('dotenv');

if (!existsSync('.env')) {
  copyFileSync('.env.example', '.env', constants.COPYFILE_EXCL);
}
const loaded = config({ quiet: true });
if (loaded.error) throw loaded.error;

const database = new URL(process.env.DATABASE_URL ?? '');
const search = new URL(process.env.MEILI_HOST ?? '');
if (
  database.protocol !== 'mysql:' ||
  database.host !== '127.0.0.1:33306' ||
  database.pathname !== '/care_dev' ||
  database.search ||
  search.origin !== 'http://127.0.0.1:37700' ||
  search.pathname !== '/' ||
  search.search
) {
  throw new Error(
    'Development setup requires the local MySQL and Meilisearch endpoints in .env.example.',
  );
}

process.env.REDIS_URL ??= 'redis://127.0.0.1:36379';

const steps = [
  ['docker', ['compose', 'up', '-d', '--wait', '--wait-timeout', '150']],
  ...['prisma:generate', 'db:migrate', 'db:seed'].map((script) => [
    process.execPath,
    [process.env.npm_execpath, 'run', script, '--workspace=cure-api'],
  ]),
];

for (const [command, args] of steps) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
