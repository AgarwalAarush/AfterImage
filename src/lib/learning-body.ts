export const bodyTooLarge = Symbol("body too large");

/** Stop reading once the request exceeds the learning input budget. */
export async function requestBody(req: Request, maxBodyBytes: number) {
  if (Number(req.headers.get("content-length")) > maxBodyBytes) return bodyTooLarge;
  const reader = req.body?.getReader();
  if (!reader) throw Error("Missing body");
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
      bytes += chunk.value.byteLength;
      if (bytes > maxBodyBytes) {
        await reader.cancel();
        return bodyTooLarge;
      }
      parts.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
}
