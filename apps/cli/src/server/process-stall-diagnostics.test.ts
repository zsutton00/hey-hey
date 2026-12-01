import { performance } from 'node:perf_hooks';
import { afterEach, expect, it, vi } from 'vitest';
import { observeOutputWrite, startEventLoopMonitor } from './process-stall-diagnostics';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('reports a slow write after it returns without copying output or changing backpressure', () => {
  const sink = { append: vi.fn() };
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
  const result = observeOutputWrite(sink, 'terminal_renderer', 'stdout', '私', () => {
    expect(sink.append).not.toHaveBeenCalled();
    clock.mockReturnValue(1400);
    return false;
  });
  expect(result).toBe(false);
  expect(sink.append).toHaveBeenCalledWith(
    expect.objectContaining({
      bytes: 3,
      durationMs: 1300,
      caller: 'terminal_renderer',
      destination: 'stdout',
    }),
  );
  expect(JSON.stringify(sink.append.mock.calls)).not.toContain('私');
});

it('reports only late ticks and stops sampling on disposal', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const sink = { append: vi.fn() };
  const stop = startEventLoopMonitor(sink);
  clock.mockReturnValue(1000);
  vi.advanceTimersByTime(1000);
  expect(sink.append).not.toHaveBeenCalled();
  clock.mockReturnValue(54000);
  vi.advanceTimersByTime(1000);
  expect(sink.append).toHaveBeenCalledWith(
    expect.objectContaining({ delayMs: 52000, elapsedMs: 53000, cpuUserMs: expect.any(Number) }),
  );
  stop();
  clock.mockReturnValue(120000);
  vi.advanceTimersByTime(1000);
  expect(sink.append).toHaveBeenCalledTimes(1);
});
