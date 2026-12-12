import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const terraform = process.env.TERRAFORM_BIN ?? 'terraform';
const available = spawnSync(terraform, ['version'], { encoding: 'utf8' }).status === 0;

test(
  'Terraform-rendered worker boot configures secrets and starts the systemd service',
  {
    skip: available ? false : 'Set TERRAFORM_BIN to run the rendered-script regression',
  },
  () => {
    const fixture = mkdtempSync(path.join(tmpdir(), 'ecomsaas-worker-boot-'));
    try {
      const template = fileURLToPath(
        new URL('../terraform/modules/vm_docker_host/startup.sh.tftpl', import.meta.url)
      );
      const expression =
        'jsonencode(templatefile(' +
        JSON.stringify(template) +
        ', ' +
        JSON.stringify({
          env_file_lines: 'NODE_ENV=production\nQUEUE_NAME=ecomsaas-automation',
          secret_fetch_lines:
            "fetch_secret 'INFISICAL_CLIENT_ID' 'bootstrap-id'\nfetch_secret 'REDIS_PASSWORD' 'redis-auth'",
          region: 'us-central1',
          container_image: 'example.invalid/worker:immutable',
        }) +
        '))\n';
      const rendered = spawnSync(terraform, ['console', '-no-color'], {
        cwd: fixture,
        encoding: 'utf8',
        input: expression,
      });
      assert.equal(rendered.status, 0, rendered.stderr);
      const script = JSON.parse(JSON.parse(rendered.stdout.trim()));
      assert.ok(script.startsWith('#!/bin/bash\n'), 'Kernel recognizes the startup interpreter');
      const bin = path.join(fixture, 'bin');
      const etc = path.join(fixture, 'etc');
      mkdirSync(bin);
      mkdirSync(path.join(etc, 'systemd/system'), { recursive: true });
      const calls = path.join(fixture, 'systemctl-calls');
      writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\n', {
        mode: 0o755,
      });
      writeFileSync(path.join(bin, 'toolbox'), '#!/bin/sh\nprintf "fixture-secret\\n"\n', {
        mode: 0o755,
      });
      writeFileSync(
        path.join(bin, 'docker-credential-gcr'),
        '#!/bin/sh\nset -eu\ntest "$HOME" = "$FIXTURE_HOME"\nmkdir -p "$HOME/.docker"\necho configured > "$HOME/.docker/config.json"\n',
        {
          mode: 0o755,
        }
      );
      const home = path.join(fixture, 'home');
      const safeScript = script
        .replaceAll('/home/ecomsaas-worker', home)
        .replaceAll('/etc/', etc + '/')
        .replaceAll('/usr/bin/', bin + '/');
      const boot = path.join(fixture, 'boot.sh');
      writeFileSync(boot, safeScript, { mode: 0o755 });
      const run = spawnSync('bash', [boot], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: bin + path.delimiter + process.env.PATH,
          CALLS: calls,
          FIXTURE_HOME: home,
        },
      });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(
        readFileSync(calls, 'utf8'),
        'daemon-reload\nenable ecomsaas-worker.service\nstart ecomsaas-worker.service\n'
      );
      const unit = readFileSync(path.join(etc, 'systemd/system/ecomsaas-worker.service'), 'utf8');
      assert.ok(unit.includes('Environment=HOME=' + home));
      assert.equal(
        readFileSync(path.join(home, '.docker/config.json'), 'utf8').trim(),
        'configured'
      );
      assert.match(unit, /^\[Unit\]\n/);
      assert.match(unit, /ExecStartPre=.*docker pull example.invalid\/worker:immutable/);
      assert.doesNotMatch(unit, /systemctl|^UNIT$/m);
      assert.equal(
        readFileSync(path.join(etc, 'ecomsaas-worker.env'), 'utf8'),
        'NODE_ENV=production\nQUEUE_NAME=ecomsaas-automation\nINFISICAL_CLIENT_ID=fixture-secret\nREDIS_PASSWORD=fixture-secret\n'
      );
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  }
);
