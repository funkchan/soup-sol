import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

test("seeds once and persists store updates", async () => {
  const original = process.cwd();
  const directory = await mkdtemp(path.join(tmpdir(), "soup-store-test-"));
  try {
    process.chdir(directory);
    const { withStore } = await import("./store");
    const seeded = await withStore((circles) => circles);
    assert.ok(seeded.length > 0);
    await withStore((circles) => { circles[0].name = "A cozy table"; }, true);
    const { mutateCircles } = await import("./circle-mutations");
    const member = seeded[0].members[0];
    await withStore((circles) => mutateCircles(circles, "POST", circles[0].id, ["goals"], { name: "Picnic", description: "", savedUsd: 3, targetUsd: 30, emoji: "🧺", color: "sage", contributors: [member.id], due: "" }), true);
    const persisted = await withStore((circles) => circles);
    assert.equal(persisted[0].name, "A cozy table");
    assert.ok(persisted[0].goals.some((goal) => goal.name === "Picnic"));
    assert.equal(JSON.parse(await readFile(path.join(directory, ".data/soup-store.json"), "utf8"))[0].name, "A cozy table");
  } finally {
    process.chdir(original);
    await rm(directory, { recursive: true, force: true });
  }
});
