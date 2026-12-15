const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const workflow = name => fs.readFileSync(path.join(root, '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');

// These run when function code is pushed, or on demand, and carry a migration
// whose functions have since been replaced by later migrations.
const GUARDED = [
  ['apply-payment-review-production-migration.yml', '20260723153000', 'Rehearse, verify, and apply only the payment-review migration'],
  ['deploy-host-balance-payments.yml', '20260731120000', 'Rehearse and apply the database migration'],
  ['deploy-voucher-booking-roles.yml', '20260814154500', 'Apply checksum-locked voucher migration'],
  ['deploy-supabase-functions.yml', '20260825143000', 'Apply staged receipt recovery migration'],
];

test('workflows never re-apply a migration that production already has', () => {
  for (const [file, version, applyStep] of GUARDED) {
    const source = workflow(file);
    const check = source.indexOf(`run: node tools/migration-applied.mjs ${version}`);
    const apply = source.indexOf(`- name: ${applyStep}\n`);
    assert.ok(check > 0 && check < apply, `${file}: check runs before apply`);
    const condition = source.slice(apply).split('\n')[1];
    assert.match(condition, /^\s+if: .*steps\.migration\.outputs\.applied == 'false'/, file);
  }
});

test('payment-review checks for a fresh migration do not block later deploys', () => {
  const source = workflow('apply-payment-review-production-migration.yml');
  const after = name => source.slice(source.indexOf(`- name: ${name}\n`)).split('\n')[1];
  assert.match(after('Verify production database state'), /applied == 'false'/);
  assert.doesNotMatch(after('Deploy schema-dependent payment-review Edge Functions'), /applied/);
});

test('the check reports history and stops on any doubt', async () => {
  const { migrationApplied } = await import('../tools/migration-applied.mjs');
  const options = reply => ({ token: 't', project: 'a'.repeat(20), fetcher: async () => reply });
  const ok = rows => ({ ok: true, json: async () => rows });
  assert.equal(await migrationApplied('20260723153000', options(ok([{ applied: true }]))), true);
  assert.equal(await migrationApplied('20260723153000', options(ok([{ applied: false }]))), false);
  await assert.rejects(migrationApplied('20260723153000', options({ ok: false, status: 403 })), /HTTP 403/);
  await assert.rejects(migrationApplied('20260723153000', options(ok([]))), /unexpected/);
  await assert.rejects(migrationApplied("1' or true", options(ok([]))), /14-digit/);
});
