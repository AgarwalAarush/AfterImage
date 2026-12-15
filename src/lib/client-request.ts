/** Bound requests without replaying uncertain writes. The signal also covers body reads. */
export async function clientRequest(url: string, init: RequestInit = {}, request: typeof fetch = fetch) {
  // A tutor submission can gather paper excerpts before creating the durable turn.
  // Status reads retain the ordinary short deadline.
  const deadline = AbortSignal.timeout(url === "/api/learning/ai" && init.method === "POST" ? 55_000 : 15_000);
  try {
    return await request(url, {...init, signal: init.signal
      ? AbortSignal.any([init.signal, deadline]) : deadline});
  } catch (error) {
    if (init.signal?.aborted) throw error;
    const write = init.method && init.method !== "GET";
    throw new Error(write
      ? "The connection was interrupted. Check whether the change was saved before trying again."
      : "The connection timed out or was interrupted. Please try again.");
  }
}
