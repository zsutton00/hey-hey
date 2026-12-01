import { performance } from 'node:perf_hooks';
import type { ServerLogSink } from './logger';

export function observeOutputWrite<T>(
  sink: Partial<ServerLogSink> | undefined,
  caller: string,
  destination: 'stdout' | 'stderr',
  chunk: string | Uint8Array,
  write: () => T,
  encoding?: BufferEncoding,
): T {
  if (!sink?.append) {
    return write();
  }
  const start = performance.now();
  try {
    return write();
  } finally {
    const durationMs = performance.now() - start;
    if (durationMs >= 1000) {
      sink.append({
        event: 'process.output.slow_write',
        level: 'warn',
        timestamp: new Date().toISOString(),
        startedAt: new Date(performance.timeOrigin + start).toISOString(),
        caller,
        destination,
        bytes: typeof chunk === 'string' ? Buffer.byteLength(chunk, encoding) : chunk.byteLength,
        durationMs,
      });
    }
  }
}

export function startEventLoopMonitor(sink: ServerLogSink): () => void {
  const intervalMs = 1000;
  let start = performance.now();
  let cpu = process.cpuUsage();
  let loop = performance.eventLoopUtilization();
  const timer = setInterval(() => {
    const now = performance.now();
    const nextCpu = process.cpuUsage();
    const nextLoop = performance.eventLoopUtilization();
    const delayMs = now - start - intervalMs;
    if (delayMs >= 3000) {
      sink.append({
        event: 'process.event_loop.stall',
        level: 'warn',
        timestamp: new Date().toISOString(),
        expectedAt: new Date(performance.timeOrigin + start + intervalMs).toISOString(),
        delayMs,
        elapsedMs: now - start,
        cpuUserMs: (nextCpu.user - cpu.user) / 1000,
        cpuSystemMs: (nextCpu.system - cpu.system) / 1000,
        eventLoopUtilization: performance.eventLoopUtilization(nextLoop, loop).utilization,
      });
    }
    start = now;
    cpu = nextCpu;
    loop = nextLoop;
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
