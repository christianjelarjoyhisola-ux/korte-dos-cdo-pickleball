// Runs every automated check at once and fails if any of them fails.
// Used before each push (.githooks/pre-push), before each deploy, and in CI.
import { spawn } from 'node:child_process';

const checks = [
  ['syntax', 'npm run check'],
  ['tests', 'npm test'],
  ['receipt function tests', 'deno test --no-lock --no-check --allow-all supabase/functions/_shared/'],
];

function run([name, command]) {
  return new Promise(resolve => {
    let output = '';
    const child = spawn(command, { shell: true });
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', error => { output += error.message; });
    child.on('close', code => resolve({ name, ok: code === 0, output }));
  });
}

const results = await Promise.all(checks.map(run));
for (const { name, ok, output } of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (ok) continue;
  const lines = output.split(/\r?\n/);
  const failures = lines.filter(line => !/^\s*(ok |#)/.test(line) && /^\s*not ok |FAILED|[Ee]rror/.test(line));
  console.log((failures.length ? failures : lines.slice(-30)).slice(0, 40).join('\n'));
}
if (results.some(result => !result.ok)) {
  console.error('\nChecks failed. Nothing should be pushed or deployed until they pass.');
  process.exitCode = 1;
}
