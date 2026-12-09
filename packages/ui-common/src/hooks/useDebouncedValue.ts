import { useCallback, useEffect, useState } from "react";

/**
 * The latest value once it has stayed unchanged for `delayMs`, and a `flush`
 * that publishes the current value without waiting.
 */
export function useDebouncedValue<T>(
  value: T,
  delayMs: number,
): [debounced: T, flush: () => void] {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);

    return () => clearTimeout(timer);
  }, [value, delayMs]);

  const flush = useCallback(() => setDebounced(value), [value]);

  return [debounced, flush];
}
