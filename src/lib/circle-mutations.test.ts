import { strict as assert } from "node:assert";
import { test } from "node:test";
import { circles as seed } from "./schema";
import { mutateCircles } from "./circle-mutations";

test("circle and related resources can be created, updated, and deleted", () => {
  const circles = structuredClone(seed);
  mutateCircles(circles, "POST", undefined, [], { name: "Friends", description: "", emoji: "🍲", member: { name: "Alex", initials: "A", color: "#ffffff", wallet: seed[0].members[0].wallet } });
  const circle = circles.at(-1)!;
  const member = circle.members[0];
  mutateCircles(circles, "POST", circle.id, ["members"], { name: "Sam", initials: "S", color: "#ffffff", wallet: member.wallet });
  const second = circle.members[1];
  mutateCircles(circles, "PATCH", circle.id, ["members", second.id], { ...second, name: "Samuel" });
  assert.equal(second.name, "Samuel");
  mutateCircles(circles, "DELETE", circle.id, ["members", second.id], undefined);
  assert.equal(circle.members.length, 1);
  mutateCircles(circles, "PATCH", circle.id, [], { name: "New name", description: "", emoji: "🍲" });
  assert.equal(circle.name, "New name");
  mutateCircles(circles, "POST", circle.id, ["goals"], { name: "Trip", description: "", savedUsd: 1, targetUsd: 10, emoji: "🚙", color: "sage", contributors: [member.id], due: "" });
  const pot = circle.goals[0];
  mutateCircles(circles, "PATCH", circle.id, ["goals", pot.id], { ...pot, savedUsd: 2 });
  assert.equal(pot.savedUsd, 0);
  mutateCircles(circles, "POST", circle.id, ["splits"], { name: "Lunch", emoji: "🍲", paidBy: member.id, date: "", totalUsd: 10, yourShareUsd: 5, status: "unsettled" });
  const split = circle.splits[0];
  assert.equal(split.status, "unsettled");
  assert.equal(circle.settlements[0].amountUsd, 5);
  mutateCircles(circles, "PATCH", circle.id, ["splits", split.id], { ...split, yourShareUsd: 6, status: "settled" });
  assert.equal(circle.settlements[0].amountUsd, 6);
  assert.equal(split.status, "unsettled");
  assert.throws(() => mutateCircles(circles, "DELETE", circle.id, ["members", member.id], undefined));
  mutateCircles(circles, "DELETE", circle.id, ["splits", split.id], undefined);
  assert.equal(circle.settlements.length, 0);
  mutateCircles(circles, "DELETE", circle.id, ["goals", pot.id], undefined);
  mutateCircles(circles, "DELETE", circle.id, [], undefined);
  assert.equal(circles.some((entry) => entry.id === circle.id), false);
});

test("member edits update settlement recipients and reject invalid wallets", () => {
  const circles = structuredClone(seed);
  const circle = circles[0];
  const maya = circle.members[1];
  const wallet = circle.members[2].wallet;
  mutateCircles(circles, "PATCH", circle.id, ["members", maya.id], { ...maya, wallet });
  assert.equal(circle.settlements.find((entry) => entry.splitId === "groceries")?.recipient, wallet);
  assert.equal(circle.settlements.length, 2);
  assert.throws(() => mutateCircles(circles, "PATCH", circle.id, ["members", maya.id], { ...maya, wallet: "invalid" }));
});
