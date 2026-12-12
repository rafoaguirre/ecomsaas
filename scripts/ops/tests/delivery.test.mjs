import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, matchesGlob } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');

function withDockerStub(run) {
  const directory = mkdtempSync(join(tmpdir(), 'ecomsaas-delivery-'));
  const log = join(directory, 'docker-calls.jsonl');
  writeFileSync(
    join(directory, 'docker'),
    `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(process.env.DOCKER_TEST_LOG, JSON.stringify(args) + '\\n');
if (process.env.DOCKER_FAIL_WORKER_PUSH && args[0] === 'push' && args[1].includes('/worker:')) process.exit(1);
if (process.env.DOCKER_FAIL_SMOKE === '1' && args[0] === 'run') process.exit(1);
`,
    { mode: 0o755 }
  );
  const env = { ...process.env, PATH: `${directory}:${process.env.PATH}`, DOCKER_TEST_LOG: log };
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  try {
    run(env, calls);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('all runtime images preserve pnpm direct-dependency links', () => {
  for (const [file, service] of [
    ['infra/docker/api.Dockerfile', 'api'],
    ['backends/api/Dockerfile', 'api'],
    ['backends/worker/Dockerfile', 'worker'],
  ]) {
    const source = read(file);
    const runner = source.split('FROM base AS runner')[1];
    assert.ok(runner, file);
    assert.match(runner, /COPY --from=build(?: --chown=node:node)? \/app\/node_modules /);
    assert.ok(runner.includes(`/app/backends/${service}/node_modules`), file);
  }
});

test('local build runs the image smoke check before publishing and prints compose settings', () => {
  for (const script of [
    'scripts/ops/build-ecomsaas-images.sh',
    'infra/scripts/build-ecomsaas-images.sh',
  ]) {
    withDockerStub((env, calls) => {
      const result = spawnSync(
        'bash',
        [script, '--branch', '.Feature/My Cart', '--registry', 'registry.example:5000'],
        {
          cwd: root,
          env,
          encoding: 'utf8',
        }
      );
      assert.equal(result.status, 0, result.stderr);
      const commands = calls().map(([command]) => command);
      assert.equal(commands[0], 'build');
      assert.ok(commands.includes('run'));
      assert.ok(commands.indexOf('run') < commands.indexOf('push'));
      assert.match(calls()[0].join(' '), /api:feature-my-cart-[0-9a-f]{32}/);
      assert.ok(commands.lastIndexOf('run') < commands.indexOf('push'));
      assert.match(result.stdout, /REGISTRY=registry.example:5000/);
      assert.match(result.stdout, /ECOMSAAS_IMAGE_TAG=feature-my-cart/);
    });
  }
});

test('an image that fails startup cannot be pushed', () => {
  withDockerStub((env, calls) => {
    const result = spawnSync(
      'bash',
      ['scripts/ops/build-ecomsaas-images.sh', '--tag', 'test', '--service', 'worker'],
      {
        cwd: root,
        env: { ...env, DOCKER_FAIL_SMOKE: '1' },
        encoding: 'utf8',
      }
    );
    assert.notEqual(result.status, 0);
    assert.ok(calls().some(([command]) => command === 'run'));
    assert.ok(!calls().some(([command]) => command === 'push'));
  });
});

test('Portainer uses registry images and shared authenticated Redis without cron/email competition', () => {
  const compose = read('docker-compose.ecomsaas.local.yml');
  for (const service of ['api', 'worker']) {
    assert.ok(compose.includes(`/ecomsaas/${service}:`));
  }
  assert.doesNotMatch(compose, /^\s+build:/m);
  assert.doesNotMatch(compose, /env_file:/);
  assert.equal((compose.match(/REDIS_HOST: redis/g) ?? []).length, 2);
  assert.equal((compose.match(/REDIS_PASSWORD: ["']\$\{REDIS_PASSWORD:\?/g) ?? []).length, 3);
  assert.match(compose, /REDISCLI_AUTH=.*redis-cli ping/);
  assert.match(compose, /QUEUE_NAME: ecomsaas-automation/);
  assert.match(compose, /WORKER_MODE: all/);
  assert.match(compose, /EMAIL_QUEUE_NAME: ecomsaas/);
  assert.match(compose, /EMAIL_CONSUMER_ENABLED: 'false'/);
  assert.doesNotMatch(read('backends/worker/.env.prod.example'), /^REDIS_URL=/m);
});

test('Portainer resolves a clean upload using only stack variables', (context) => {
  const available = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
  if (available.status !== 0) {
    context.skip('Docker Compose CLI unavailable');
    return;
  }
  const directory = mkdtempSync(join(tmpdir(), 'ecomsaas-compose-'));
  try {
    const result = spawnSync(
      'docker',
      [
        'compose',
        '--project-directory',
        directory,
        '-f',
        join(root, 'docker-compose.ecomsaas.local.yml'),
        'config',
        '--quiet',
      ],
      {
        cwd: directory,
        env: {
          PATH: process.env.PATH,
          ECOMSAAS_IMAGE_TAG: 'release-fixture',
          REDIS_PASSWORD: 'fixture',
          SUPABASE_URL: 'https://fixture.example',
          SUPABASE_ANON_KEY: 'fixture',
          SUPABASE_SERVICE_ROLE_KEY: 'fixture',
          SUPABASE_JWT_SECRET: 'fixture',
          STRIPE_SECRET_KEY: 'sk_test_fixture',
          STRIPE_WEBHOOK_SECRET: 'fixture',
        },
        encoding: 'utf8',
      }
    );
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const imageBase = 'us-docker.pkg.dev/project/images/api';
const oldDigest = imageBase + '@sha256:' + 'a'.repeat(64);
const newDigest = imageBase + '@sha256:' + 'b'.repeat(64);
const wrongDigest = imageBase + '@sha256:' + 'c'.repeat(64);

function withRolloutFixture(failure, verify, splitTraffic = false) {
  const directory = mkdtempSync(join(tmpdir(), 'ecomsaas-rollout-'));
  const stateFile = join(directory, 'state.json');
  const initial = {
    latest: 'unserved-revision',
    traffic: splitTraffic
      ? [
          { revisionName: 'old-revision', percent: 50 },
          { revisionName: 'unserved-revision', percent: 50 },
        ]
      : [{ revisionName: 'old-revision', percent: 100, latestRevision: false }],
    revisions: { 'old-revision': oldDigest, 'unserved-revision': wrongDigest },
    tags: {
      [imageBase + ':deployed-demo']: oldDigest,
      [imageBase + ':rollback-demo']: wrongDigest,
    },
    desiredDigest: failure === 'same-digest' ? oldDigest : newDigest,
    wrongDigest,
    calls: [],
  };
  writeFileSync(stateFile, JSON.stringify(initial));
  const fixture = new URL('./fixtures/rollout-gcloud.mjs', import.meta.url).href;
  writeFileSync(
    join(directory, 'gcloud'),
    '#!/usr/bin/env node\nawait import(' + JSON.stringify(fixture) + ');\n',
    { mode: 0o755 }
  );
  try {
    const result = spawnSync('bash', ['scripts/ops/deploy-api-image.sh'], {
      cwd: root,
      env: {
        ...process.env,
        PATH: directory + ':' + process.env.PATH,
        GCLOUD_TEST_STATE: stateFile,
        GCLOUD_TEST_FAILURE: failure,
        GCP_PROJECT_ID: 'project',
        GCP_REGION: 'us-central1',
        CLOUD_RUN_API_SERVICE: 'api',
        IMAGE: imageBase + ':main-new',
      },
      encoding: 'utf8',
    });
    verify(result, JSON.parse(readFileSync(stateFile, 'utf8')), initial);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('deployment after a pinned rollback explicitly serves and pins the verified new digest', () => {
  withRolloutFixture('', (result, state) => {
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(state.traffic, [
      { revisionName: 'new-revision', percent: 100, latestRevision: true },
    ]);
    assert.equal(state.tags[imageBase + ':rollback-demo'], oldDigest);
    assert.equal(state.tags[imageBase + ':deployed-demo'], newDigest);
    const deployment = state.calls.find((args) => args[0] === 'run' && args[1] === 'deploy');
    assert.ok(deployment.includes('--no-traffic'));
    assert.equal(deployment[deployment.indexOf('--image') + 1], newDigest);
    const rollback = state.calls.findIndex((args) => args[5] === imageBase + ':rollback-demo');
    const deploy = state.calls.indexOf(deployment);
    const route = state.calls.findIndex((args) => args[2] === 'update-traffic');
    const pin = state.calls.findIndex((args) => args[5] === imageBase + ':deployed-demo');
    assert.ok(deploy < route && route < pin && pin < rollback);
    assert.ok(
      state.calls
        .slice(route + 1, pin)
        .some((args) => args[1] === 'services' && args[2] === 'describe')
    );
    assert.ok(
      state.calls
        .slice(route + 1, pin)
        .some((args) => args[1] === 'revisions' && args[3] === 'new-revision')
    );
  });
});

for (const failure of ['deploy', 'wrong-digest']) {
  test('a ' + failure + ' failure leaves the old serving image and deployment pin intact', () => {
    withRolloutFixture(failure, (result, state) => {
      assert.notEqual(result.status, 0);
      assert.equal(state.traffic[0].revisionName, 'old-revision');
      assert.equal(state.tags[imageBase + ':deployed-demo'], oldDigest);
      assert.equal(state.tags[imageBase + ':rollback-demo'], wrongDigest);
      assert.ok(!state.calls.some((args) => args[2] === 'update-traffic'));
    });
  });
}

for (const failure of [
  'rollback-pin',
  'fixed-target',
  'traffic',
  'traffic-response',
  'unserved',
  'deployed-pin',
]) {
  test(
    'a ' + failure + ' failure restores and verifies the previous traffic and deployment pin',
    () => {
      withRolloutFixture(failure, (result, state) => {
        assert.notEqual(result.status, 0);
        assert.deepEqual(state.traffic, [
          { revisionName: 'old-revision', percent: 100, latestRevision: false },
        ]);
        assert.equal(state.tags[imageBase + ':rollback-demo'], wrongDigest);
        assert.equal(state.tags[imageBase + ':deployed-demo'], oldDigest);
        assert.match(result.stderr, /Restoring traffic to old-revision/);
        const restore = state.calls.findIndex(
          (args) => args[2] === 'update-traffic' && args.includes('old-revision=100')
        );
        assert.ok(restore > 0);
        assert.ok(
          state.calls
            .slice(restore + 1)
            .some((args) => args[1] === 'services' && args[2] === 'describe')
        );
        assert.ok(
          state.calls
            .slice(restore + 1)
            .some((args) => args[1] === 'revisions' && args[3] === 'old-revision')
        );
      });
    }
  );
}

test('deployment refuses split traffic before changing the service or its pins', () => {
  withRolloutFixture(
    '',
    (result, state, initial) => {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Expected one serving revision at 100 percent/);
      assert.deepEqual(state.traffic, initial.traffic);
      assert.deepEqual(state.tags, initial.tags);
      assert.ok(
        !state.calls.some(
          (args) => args[1] === 'deploy' || args[2] === 'tags' || args[2] === 'update-traffic'
        )
      );
    },
    true
  );
});

test('build contexts and Git exclude production credentials and host dependency artifacts', () => {
  const dockerPatterns = read('.dockerignore').split('\n').filter(Boolean);
  for (const path of [
    '.env',
    'backends/api/.env.prod',
    'packages/domain/node_modules/native.node',
    'gha-creds-example.json',
    'portainer.env',
  ]) {
    assert.ok(
      dockerPatterns.some(
        (pattern) => matchesGlob(path, pattern) || matchesGlob(path, `${pattern}/**`)
      ),
      path
    );
  }
  const gitPatterns = read('.gitignore')
    .split('\n')
    .filter((line) => line && !line.startsWith('#'));
  for (const path of ['backends/api/.env.prod', 'backends/worker/.env.prod', 'portainer.env']) {
    assert.ok(
      gitPatterns.some((pattern) => matchesGlob(basename(path), pattern)),
      path
    );
  }
});

test('deployment requires successful same-SHA CI and checks out that revision before cloud authentication', () => {
  const workflow = read('.github/workflows/deploy.yml');
  assert.match(workflow, /workflow_run:[\s\S]*workflows: \['CI'\]/);
  assert.match(workflow, /head_branch == 'main'/);
  assert.match(workflow, /head_repository.full_name == github.repository/);
  assert.match(workflow, /ref: \$\{\{ env.DEPLOY_SHA \}\}/);
  assert.match(workflow, /head_sha: sha/);
  assert.match(workflow, /run.head_sha === sha && run.conclusion === 'success'/);
  assert.ok(workflow.indexOf('Require successful CI') < workflow.indexOf('Authenticate to GCP'));
  assert.match(workflow, /run: bash scripts\/ops\/smoke-image.sh api/);
  assert.ok(
    workflow.indexOf('Verify default container startup') <
      workflow.indexOf('Publish verified image')
  );
  assert.match(workflow, /main.commit.sha !== sha/);
});

test('the first release publishes a pinned image without assuming Cloud Run already exists', () => {
  const workflow = read('.github/workflows/deploy.yml');
  assert.match(workflow, /workflow_run' &&\s+vars\.GCP_DEMO_AUTO_DEPLOY == 'true' &&/);
  assert.match(workflow, /default: publish-only/);
  assert.match(workflow, /api_image_digest = "%s"/);
  const deploy = workflow.slice(workflow.indexOf('- name: Deploy new revision'));
  assert.match(deploy, /if: github.event_name == 'workflow_run' \|\| inputs.operation == 'deploy'/);
  assert.match(deploy, /IMAGE: \$\{\{ steps.publish.outputs.image \}\}/);
  assert.match(deploy, /run: bash scripts\/ops\/deploy-api-image.sh/);
});

test('redeploying the serving digest preserves the distinct rollback image and follows latest configuration', () => {
  withRolloutFixture('same-digest', (result, state) => {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(state.tags[imageBase + ':rollback-demo'], wrongDigest);
    assert.equal(state.traffic[0].latestRevision, true);
  });
});
test('a partial pair push cannot overwrite an earlier release or advertise the incomplete pair', () => {
  withDockerStub((env, calls) => {
    const build = (extra) =>
      spawnSync('bash', ['scripts/ops/build-ecomsaas-images.sh', '--tag', 'release'], {
        cwd: root,
        env: { ...env, ...extra },
        encoding: 'utf8',
      });
    const good = build({});
    assert.equal(good.status, 0, good.stderr);
    const tag = good.stdout.match(/ECOMSAAS_IMAGE_TAG=(.+)/)[1];
    const bad = build({ DOCKER_FAIL_WORKER_PUSH: '1' });
    assert.notEqual(bad.status, 0);
    assert.doesNotMatch(bad.stdout, /ECOMSAAS_IMAGE_TAG=/);
    assert.ok(
      calls()
        .filter(([cmd]) => cmd === 'push')
        .slice(-2)
        .every(([, image]) => !image.endsWith(':' + tag))
    );
  });
});

test('a lost rollback-tag response commits when readback confirms the outgoing digest', () => {
  withRolloutFixture('rollback-response', (result, state) => {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(state.tags[imageBase + ':rollback-demo'], oldDigest);
    assert.equal(state.tags[imageBase + ':deployed-demo'], newDigest);
    assert.equal(state.traffic[0].revisionName, 'new-revision');
  });
});

test('publishing a mutable latest alias is rejected before either image changes', () => {
  const result = spawnSync(
    'bash',
    [
      'scripts/ops/build-ecomsaas-images.sh',
      '--tag',
      'release',
      '--also-latest',
      '--service',
      'api',
    ],
    { cwd: root, encoding: 'utf8' }
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /requires --no-push/);
});
