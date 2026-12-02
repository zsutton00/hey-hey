// Runs one supervisor in its own process so a test can end it abruptly, as a crash would.
// Prints "ready" once the workspace is open.
import { NativeSupervisor } from '../../src/native-supervisor.ts';

const options = JSON.parse(process.argv[2] ?? '{}');
const supervisor = new NativeSupervisor({
  ...options,
  nodeExecutable: process.execPath,
  clipboard: { copy: async () => ({ copied: false, cause: 'no clipboard in tests' }) },
});
if (await supervisor.start()) {
  process.stdout.write('ready\n');
  setInterval(() => undefined, 60_000);
} else {
  console.log(`failed ${JSON.stringify(supervisor.state)}`);
  await supervisor.shutdown();
  process.exitCode = 1;
}
