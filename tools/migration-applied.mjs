// Tells a workflow whether a migration is already recorded in production.
// Re-applying an old migration would put back functions that later migrations
// have replaced, so the apply step runs only when this reports applied=false.
// Any doubt (bad credentials, failed request) stops the workflow instead.
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export async function migrationApplied(version, { token, project, fetcher = fetch }) {
  if (!/^\d{14}$/.test(version || '')) throw new Error('A 14-digit migration version is required');
  if (!token || !/^[a-z0-9]{20}$/.test(project || '')) throw new Error('Supabase deployment credentials/project are required');
  const response = await fetcher(`https://api.supabase.com/v1/projects/${project}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `select exists (
        select 1 from supabase_migrations.schema_migrations where version = '${version}'
      ) as applied;`,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`Migration history check failed with HTTP ${response.status}`);
  const rows = await response.json();
  if (typeof rows?.[0]?.applied !== 'boolean') throw new Error('Migration history check returned an unexpected result');
  return rows[0].applied;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = process.argv[2];
  const applied = await migrationApplied(version, {
    token: process.env.SUPABASE_ACCESS_TOKEN,
    project: process.env.SUPABASE_PROJECT_REF,
  });
  console.log(applied ? `Migration ${version} is already applied; it will not be re-applied.` : `Migration ${version} is not applied yet.`);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `applied=${applied}\n`);
}
