export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const expected = process.env.SOUP_PUBLIC_ORIGIN ?? new URL(request.url).origin;
  if (!origin) return false;
  try {
    const target = new URL(expected);
    if (origin === target.origin) return true;
    if (process.env.NODE_ENV === "production") return false;
    const source = new URL(origin);
    const loopback = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1";
    return origin === source.origin && source.protocol === "http:" && target.protocol === "http:" &&
      source.port === target.port && loopback(source.hostname) && loopback(target.hostname);
  } catch { return false; }
}

export class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function readJson(request: Request, requireOrigin = true): Promise<unknown> {
  if (requireOrigin && !isSameOrigin(request)) throw new RequestError("A same-origin request is required.", 403);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) throw new RequestError("Content-Type must be application/json.", 415);
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > 16384)) throw new RequestError("Request body is too large.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError("JSON body is required.", 400);
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 16384) { await reader.cancel(); throw new RequestError("Request body is too large.", 413); }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw new RequestError("Invalid JSON.", 400); }
}
