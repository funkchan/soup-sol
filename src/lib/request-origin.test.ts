import { test } from "node:test";
import assert from "node:assert/strict";
import { isSameOrigin, readJson, RequestError } from "./request-origin";

test("mutation bodies require same-origin JSON and obey the size limit", async () => {
  const url = "https://soup.test/api/circles";
  assert.equal(isSameOrigin(new Request(url)), false);
  const create = (origin: string, type: string, body: string) => new Request(url, { method: "POST", headers: { origin, "content-type": type }, body });
  await assert.rejects(readJson(create("https://evil.test", "application/json", "{}")), (error) => error instanceof RequestError && error.status === 403);
  await assert.rejects(readJson(create("https://soup.test", "text/plain", "{}")), (error) => error instanceof RequestError && error.status === 415);
  await assert.rejects(readJson(create("https://soup.test", "application/json", `"${"x".repeat(16384)}"`)), (error) => error instanceof RequestError && error.status === 413);
  assert.deepEqual(await readJson(create("https://soup.test", "application/json", "{}")), {});
});

test("development accepts loopback aliases only with the same HTTP port", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalOrigin = process.env.SOUP_PUBLIC_ORIGIN;
  try {
    Object.defineProperty(process.env, "NODE_ENV", { value: "development", writable: true, enumerable: true, configurable: true });
    delete process.env.SOUP_PUBLIC_ORIGIN;
    const request = (url: string, origin: string) => new Request(url, { headers: { origin } });
    assert.equal(isSameOrigin(request("http://localhost:3000/api", "http://127.0.0.1:3000")), true);
    assert.equal(isSameOrigin(request("http://127.0.0.1:3000/api", "http://localhost:3000")), true);
    assert.equal(isSameOrigin(request("http://localhost:3000/api", "http://127.0.0.1:3001")), false);
    assert.equal(isSameOrigin(request("https://localhost:3000/api", "https://127.0.0.1:3000")), false);
    assert.equal(isSameOrigin(request("http://example.com:3000/api", "http://localhost:3000")), false);
    assert.equal(isSameOrigin(request("http://localhost:3000/api", "http://127.0.0.1:3000/path")), false);
    Object.defineProperty(process.env, "NODE_ENV", { value: "production", writable: true, enumerable: true, configurable: true });
    assert.equal(isSameOrigin(request("http://localhost:3000/api", "http://127.0.0.1:3000")), false);
  } finally {
    if (originalNodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Object.defineProperty(process.env, "NODE_ENV", { value: originalNodeEnv, writable: true, enumerable: true, configurable: true });
    if (originalOrigin === undefined) delete process.env.SOUP_PUBLIC_ORIGIN;
    else process.env.SOUP_PUBLIC_ORIGIN = originalOrigin;
  }
});
