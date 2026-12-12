import fs from 'node:fs';

const file = process.env.GCLOUD_TEST_STATE;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
state.calls.push(args);
const failure = process.env.GCLOUD_TEST_FAILURE;
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const failOnce = (name) => {
  if (failure === name && !state.failed) {
    state.failed = true;
    save();
    process.exit(1);
  }
};

if (args.slice(0, 4).join(' ') === 'artifacts docker images describe') {
  console.log(state.tags[args[4]] ?? state.desiredDigest);
} else if (args.slice(0, 3).join(' ') === 'run services describe') {
  console.log(
    JSON.stringify({
      status: {
        traffic: state.traffic,
        latestReadyRevisionName: state.latest,
      },
    })
  );
} else if (args.slice(0, 3).join(' ') === 'run revisions describe') {
  const name = args[3];
  console.log(
    failure === 'wrong-digest' && name === 'new-revision'
      ? state.wrongDigest
      : state.revisions[name]
  );
} else if (args.slice(0, 4).join(' ') === 'artifacts docker tags add') {
  const [source, target] = args.slice(4, 6);
  if (target.endsWith(':rollback-demo')) failOnce('rollback-pin');
  state.tags[target] = source;
  // Model a successful mutation whose response is lost, not just a failure
  // before the API has changed the tag.
  if (target.endsWith(':rollback-demo')) failOnce('rollback-response');
  if (target.endsWith(':deployed-demo')) failOnce('deployed-pin');
} else if (args.slice(0, 2).join(' ') === 'run deploy') {
  failOnce('deploy');
  state.latest = 'new-revision';
  state.revisions[state.latest] = args[args.indexOf('--image') + 1];
  // Existing pinned traffic stays on old-revision, matching Cloud Run behavior.
  console.log(state.latest);
} else if (args.slice(0, 3).join(' ') === 'run services update-traffic') {
  const target = args[args.indexOf('--to-revisions') + 1];
  const latestRevision = args.includes('--to-latest');
  const name = latestRevision ? state.latest : target.split('=')[0];
  if (name === 'new-revision') failOnce('traffic');
  state.traffic = [{ revisionName: name, percent: 100, latestRevision }];
  if (name === 'new-revision') {
    failOnce('traffic-response');
    if (failure === 'fixed-target') state.traffic[0].latestRevision = false;
    if (failure === 'unserved') {
      state.traffic = [{ revisionName: 'old-revision', percent: 100 }];
    }
  }
} else {
  throw new Error(`Unexpected gcloud command ${JSON.stringify(args)}`);
}
save();
