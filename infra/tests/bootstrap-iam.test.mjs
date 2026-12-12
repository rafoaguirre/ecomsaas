import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('../scripts/bootstrap_tfc_gcp.sh', import.meta.url));

function bootstrap(profile, extra = [], organization = '987654321') {
  const directory = mkdtempSync(path.join(tmpdir(), 'ecomsaas-iam-bootstrap-'));
  const calls = path.join(directory, 'calls.jsonl');
  writeFileSync(
    path.join(directory, 'gcloud'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GCLOUD_CALLS, JSON.stringify(args) + '\\n');
if (args[0] === 'projects' && args[1] === 'describe') console.log('123456789');
if (args[0] === 'projects' && args[1] === 'get-ancestors') console.log(process.env.FIXTURE_ORGANIZATION);
if (args.includes('providers') && args.includes('describe')) process.exit(1);
if (args[0] === 'projects' && args[1] === 'get-iam-policy') {
  console.log('roles/run.admin\\tserviceAccount:tfc-run@fixture-project.iam.gserviceaccount.com');
}
if (args.includes('add-iam-policy-binding')) {
  const role = args.find(arg => arg.startsWith('--role='));
  if (!role || role === '--role=') process.exit(8);
  if (args[0] === 'projects' && role === '--role=roles/orgpolicy.policyAdmin') process.exit(9);
}
`,
    { mode: 0o755 }
  );
  const result = spawnSync(
    'bash',
    [
      script,
      '--service-account-email',
      'tfc-run@fixture-project.iam.gserviceaccount.com',
      '--workspace',
      'ecomsaas-fixture-deployments',
      '--role-profile',
      profile,
      ...extra,
    ],
    {
      env: {
        ...process.env,
        PATH: `${directory}${path.delimiter}${process.env.PATH}`,
        GCLOUD_CALLS: calls,
        FIXTURE_ORGANIZATION: organization,
      },
      encoding: 'utf8',
    }
  );
  const commands = existsSync(calls)
    ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : [];
  rmSync(directory, { recursive: true, force: true });
  return { ...result, commands };
}

test('every documented project profile completes without organization-only or empty role grants', () => {
  for (const profile of [
    'demo-access',
    'demo-data',
    'demo-deployments',
    'scale-access',
    'scale-data',
    'scale-deployments',
    'demo-shared',
    'scale-shared',
    'none',
  ]) {
    const result = bootstrap(
      profile,
      profile.endsWith('-shared') ? ['--allow-shared-role-profile'] : []
    );
    assert.equal(result.status, 0, `${profile}: ${result.stderr}`);
    assert.ok(result.commands.every((args) => args[0] !== 'organizations'));
    const roles = result.commands
      .filter((args) => args[0] === 'projects' && args[1] === 'add-iam-policy-binding')
      .map((args) => args.find((arg) => arg.startsWith('--role=')));
    assert.ok(
      roles.every((role) => role !== '--role=' && role !== '--role=roles/orgpolicy.policyAdmin')
    );
    if (profile.startsWith('scale-') && ['scale-deployments', 'scale-shared'].includes(profile)) {
      assert.ok(roles.includes('--role=roles/binaryauthorization.policyEditor'));
      assert.ok(roles.includes('--role=roles/binaryauthorization.attestorsEditor'));
    }
    if (profile === 'none') assert.deepEqual(roles, []);
  }
});

test('explicit organization administration is granted on the verified parent organization', () => {
  const result = bootstrap('scale-deployments', ['--organization-id', '987654321']);
  assert.equal(result.status, 0, result.stderr);
  const organizationGrant = result.commands.filter((args) => args[0] === 'organizations');
  assert.deepEqual(organizationGrant, [
    [
      'organizations',
      'add-iam-policy-binding',
      '987654321',
      '--member=serviceAccount:tfc-run@fixture-project.iam.gserviceaccount.com',
      '--role=roles/orgpolicy.policyAdmin',
      '--quiet',
    ],
  ]);
});

test('an unrelated organization is rejected before IAM mutations', () => {
  const result = bootstrap('scale-deployments', ['--organization-id', '987654321'], '222222222');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /is not in organization/);
  assert.ok(result.commands.every((args) => !args.includes('add-iam-policy-binding')));
});

test('organization-only roles cannot enter the extra project role list', () => {
  const result = bootstrap('scale-deployments', ['--role', 'roles/orgpolicy.policyAdmin']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cannot be a project --role/);
  assert.deepEqual(result.commands, []);
});

test('invalid organization IDs and unrelated profiles fail before gcloud calls', () => {
  for (const [profile, args] of [
    ['scale-deployments', ['--organization-id', '']],
    ['scale-deployments', ['--organization-id', 'not-a-number']],
    ['demo-access', ['--organization-id', '987654321']],
  ]) {
    const result = bootstrap(profile, args);
    assert.equal(result.status, 1);
    assert.deepEqual(result.commands, []);
  }
});

test('scale policy management retains its default and resource addresses', () => {
  const variables = readFileSync(
    new URL('../terraform/gcp-scale/deployments/vars.tf', import.meta.url),
    'utf8'
  );
  const deployment = readFileSync(
    new URL('../terraform/gcp-scale/deployments/main.tf', import.meta.url),
    'utf8'
  );
  const module = readFileSync(
    new URL('../terraform/modules/org_policies/main.tf', import.meta.url),
    'utf8'
  );
  assert.match(variables, /variable "manage_org_policies"\s*\{[^}]*default\s*=\s*true/);
  assert.match(deployment, /module "org_policies"\s*\{[^}]*enabled\s*=\s*var.manage_org_policies/);
  assert.doesNotMatch(deployment.match(/module "org_policies"\s*\{[^}]*\}/)[0], /count\s*=/);
  assert.match(module, /for_each\s*=\s*var.enabled \? var.boolean_constraints : \{\}/);
});

test('a misspelled role profile aborts before IAM reconciliation', () => {
  for (const flags of [[], ['--dry-run']]) {
    const result = bootstrap('demo-deploymnts', ['--reconcile-project-roles', ...flags]);
    assert.doesNotMatch(result.stdout, /remove-iam-policy-binding/);
    assert.match(result.stderr, /Unknown role profile/);
    assert.equal(result.status, 1);
    assert.deepEqual(result.commands, []);
  }
});
