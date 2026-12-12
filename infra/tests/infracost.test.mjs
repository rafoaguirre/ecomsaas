import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const helper = fileURLToPath(new URL('../scripts/infracost-breakdown.sh', import.meta.url));
const workflow = readFileSync(
  new URL('../../.github/workflows/infracost.yml', import.meta.url),
  'utf8'
);

function fixture(run) {
  const directory = mkdtempSync(path.join(tmpdir(), 'ecomsaas-infracost-'));
  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('the first infrastructure release gets an empty base without invoking pricing', () => {
  fixture((directory) => {
    const output = path.join(directory, 'empty baseline.json');
    const result = spawnSync('bash', [helper, path.join(directory, 'missing terraform'), output], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const baseline = JSON.parse(readFileSync(output, 'utf8'));
    assert.equal(baseline.version, '0.2');
    assert.equal(baseline.currency, 'USD');
    assert.deepEqual(baseline.projects, []);
    assert.equal(baseline.totalMonthlyCost, null);
    assert.deepEqual(baseline.summary, {});
  });
});

test('an existing base uses the real estimate and propagates configured pricing failures', () => {
  fixture((directory) => {
    const terraform = path.join(directory, 'terraform code');
    const output = path.join(directory, 'baseline.json');
    const log = path.join(directory, 'args');
    mkdirSync(terraform);
    writeFileSync(
      path.join(directory, 'infracost'),
      '#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGS"\nexit "${PRICING_STATUS:-0}"\n',
      { mode: 0o755 }
    );
    for (const status of [0, 37]) {
      const result = spawnSync('bash', [helper, terraform, output], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: directory + path.delimiter + process.env.PATH,
          ARGS: log,
          PRICING_STATUS: String(status),
        },
      });
      assert.equal(result.status, status, result.stderr);
      assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
        'breakdown',
        '--path=' + terraform,
        '--format=json',
        '--out-file=' + output,
      ]);
    }
  });
});

test('missing cost credentials produce an explicit skip while configured credentials enable estimation', () => {
  const start = workflow.indexOf('        run: |\n') + '        run: |\n'.length;
  const script = workflow
    .slice(start, workflow.indexOf('\n      - name:', start))
    .split('\n')
    .map((line) => line.slice(10))
    .join('\n');
  fixture((directory) => {
    for (const key of ['', 'synthetic-key']) {
      const output = path.join(directory, 'outputs');
      const summary = path.join(directory, 'summary');
      writeFileSync(output, '');
      writeFileSync(summary, '');
      const result = spawnSync('bash', ['-e', '-c', script], {
        encoding: 'utf8',
        env: {
          ...process.env,
          INFRACOST_API_KEY: key,
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: summary,
        },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(output, 'utf8').trim(), 'enabled=' + Boolean(key));
      if (!key) assert.match(readFileSync(summary, 'utf8'), /Cost estimate skipped/);
      assert.ok(!result.stdout.includes('synthetic-key'));
    }
  });
  for (const step of workflow.split('      - name:').slice(2)) {
    assert.match(step, /if: steps.cost-config.outputs.enabled == 'true'/);
  }
  assert.match(workflow, /ref: \$\{\{ github.event.pull_request.base.sha \}\}/);
});
