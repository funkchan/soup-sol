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
