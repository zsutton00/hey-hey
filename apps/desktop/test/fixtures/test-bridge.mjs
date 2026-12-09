// A stand-in for the bridge worker slot: it registers a lifecycle owner in the profile, reports
// the run IDs listed in HEYHEY_TEST_BRIDGE_RUNS (default: test-runs.json in the profile) as
// active work, and exits when its owner is
// stopped. The production bridge worker comes with Get Started enrollment.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BundleInstallation, LocalLifecycleOwners } from '@hey-hey/cli/local-supervisor';

const profile = process.env.HEYHEY_LOCAL_PROFILE;
if (!profile) {
  console.error('HEYHEY_LOCAL_PROFILE is required');
  process.exit(2);
}
const runsFile = process.env.HEYHEY_TEST_BRIDGE_RUNS ?? join(profile, 'test-runs.json');

const activeRunIds = () => (existsSync(runsFile) ? JSON.parse(readFileSync(runsFile, 'utf8')) : []);
const runtime = {
  presentationSources: { sessions: { activeRunIds } },
  async close() {
    setTimeout(() => process.exit(0), 200);
  },
};

const owners = new LocalLifecycleOwners(new BundleInstallation(profile));
await owners.register(runtime);
process.on('SIGTERM', () => process.exit(0));
// The supervisor's stop message, as for the production bridge.
process.on('disconnect', () => process.exit(0));
setInterval(() => undefined, 60_000);
