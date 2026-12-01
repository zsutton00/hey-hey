import { runRenderer } from './renderer';

Object.assign(process.stdin, {
  isTTY: true,
  setRawMode(raw: boolean) {
    process.stderr.write(`raw:${String(raw)}\n`);
  },
});
Object.assign(process.stdout, { isTTY: true, columns: 100, rows: 30 });
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (
  chunk,
  encodingOrCallback?: BufferEncoding | ((err?: Error | null) => void),
  callback?: (err?: Error | null) => void,
) => {
  if (String(chunk).includes('hold-renderer-output')) {
    process.stdout.write = write;
    process.stderr.write('holding-output\n');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
  }
  return typeof encodingOrCallback === 'string'
    ? write(chunk, encodingOrCallback, callback)
    : write(chunk, encodingOrCallback);
};
void runRenderer();
