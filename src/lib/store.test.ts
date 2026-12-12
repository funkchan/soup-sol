import { strict as assert } from "node:assert";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

test("seeds once and persists store updates", async () => {
  const original = process.cwd();
  const originalDataDir = process.env.SOUP_DATA_DIR;
  const directory = await mkdtemp(path.join(tmpdir(), "soup-store-test-"));
  try {
    process.chdir(directory);
    process.env.SOUP_DATA_DIR = path.join(directory, ".data");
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
    await writeFile(path.join(directory, ".data/soup-store.json"), "{corrupt");
    const recovered = await withStore((circles) => circles);
    assert.ok(recovered.length > 0);
    const backup = (await readdir(path.join(directory, ".data"))).find((name) => name.endsWith(".bak"));
    assert.ok(backup);
    assert.equal(await readFile(path.join(directory, ".data", backup), "utf8"), "{corrupt");
  } finally {
    process.chdir(original);
    if (originalDataDir === undefined) delete process.env.SOUP_DATA_DIR; else process.env.SOUP_DATA_DIR = originalDataDir;
    await rm(directory, { recursive: true, force: true });
  }
});
