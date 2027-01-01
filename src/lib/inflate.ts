/**
 * Streaming gzip inflation with a hard decompressed-size cap.
 *
 * A naive `gunzipSync` would allocate the full output before any check, so a
 * 50KB "gzip bomb" could expand to gigabytes of memory. Inflating through the
 * platform DecompressionStream lets us abort as soon as the cap is crossed.
 */

export class DecompressionLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecompressionLimitError";
  }
}

export async function gunziplessInflate(
  gzipped: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  // DecompressionStream is a global in Node >= 18.
  const DecStream = globalThis.DecompressionStream;
  if (typeof DecStream !== "function") {
    throw new DecompressionLimitError("DecompressionStream unavailable in this runtime");
  }
  const stream = new Blob([gzipped as BlobPart])
    .stream()
    .pipeThrough(new DecStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new DecompressionLimitError(
        `decompressed archive exceeds ${maxBytes} byte cap (possible gzip bomb)`,
      );
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    merged.set(chunk, at);
    at += chunk.byteLength;
  }
  return merged;
}
