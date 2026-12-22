// A small memory for things that are slow to read and change rarely: the hotel's rates and its knowledge base answers.
// Each server keeps its own; nothing here decides a booking, a test number or whether the bot is on.

type Entry<T> = { at: number; value?: T; loading?: Promise<T> };

/**
 * Younger than `freshMs`: from memory. Up to `staleMs`: from memory too, while a new copy is loaded for the next guest.
 * Older or missing: loaded now. Guests who ask at the same moment share one request, and a failure is not remembered.
 */
export function remember<T>(opts: { freshMs: number; staleMs: number; keep?: (value: T) => boolean; now?: () => number }) {
  const entries = new Map<string, Entry<T>>();
  const now = opts.now ?? Date.now;
  const load = (key: string, get: () => Promise<T>): Promise<T> => {
    const known = entries.get(key);
    if (known?.loading) return known.loading;
    const loading = get().then(
      (value) => {
        if (opts.keep?.(value) ?? true) entries.set(key, { at: now(), value });
        else forget(key);
        return value;
      },
      (error) => {
        forget(key);
        throw error;
      }
    );
    entries.set(key, { at: known?.at ?? 0, value: known?.value, loading });
    return loading;
  };
  /** After a failed load: the old value stays usable until it is too old. */
  const forget = (key: string) => {
    const known = entries.get(key);
    if (known?.value !== undefined) entries.set(key, { at: known.at, value: known.value });
    else entries.delete(key);
  };
  return async (key: string, get: () => Promise<T>): Promise<T> => {
    const known = entries.get(key);
    const age = known?.value === undefined ? Infinity : now() - known.at;
    if (age < opts.freshMs) return known!.value!;
    if (age < opts.staleMs) {
      load(key, get).catch(() => {});
      return known!.value!;
    }
    if (entries.size > 200) for (const [old, entry] of entries) if (!entry.loading) entries.delete(old);
    return load(key, get);
  };
}
