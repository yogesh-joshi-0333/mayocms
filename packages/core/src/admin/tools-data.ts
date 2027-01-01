/**
 * One reader for the Tools GET endpoints. Several cards on the Site health
 * tab need the same answer at the same moment (site health, database,
 * hosting): concurrent asks for one address share a single request instead
 * of asking the server twice. Nothing is kept after the answer arrives, so
 * "Check again" and a later visit always read fresh data.
 */
const inFlight = new Map<string, Promise<unknown>>();

/** The `data` of a Tools GET answer, or null when it could not be read. */
export function fetchToolsJson(url: string): Promise<unknown> {
  const pending = inFlight.get(url);
  if (pending) return pending;
  const request = (async (): Promise<unknown> => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const json = (await res.json().catch(() => null)) as { success?: boolean; data?: unknown } | null;
      return json?.success ? (json.data ?? null) : null;
    } catch {
      return null;
    }
  })();
  inFlight.set(url, request);
  void request.finally(() => {
    if (inFlight.get(url) === request) inFlight.delete(url);
  });
  return request;
}
