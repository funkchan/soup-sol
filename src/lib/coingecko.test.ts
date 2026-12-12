import { strict as assert } from "node:assert";
import { test } from "node:test";
import { assessLiquidity } from "./coingecko";
import { PublicKey } from "@solana/web3.js";
import { demoWallets } from "./schema";

test("seeded demo recipients are valid on-curve public keys", () => {
  for (const address of demoWallets) assert.equal(PublicKey.isOnCurve(new PublicKey(address).toBytes()), true);
});

test("classifies threshold boundaries and absolute price movement", () => {
  assert.equal(assessLiquidity(["49999.99"], 0).guard, "BLOCKED");
  assert.equal(assessLiquidity(["50000"], 0).guard, "CAUTION");
  assert.equal(assessLiquidity(["249999.99"], 0).guard, "CAUTION");
  assert.equal(assessLiquidity(["250000"], 14.99).guard, "SAFE");
  assert.equal(assessLiquidity(["250000"], -15).guard, "CAUTION");
});

test("uses the deepest reported pool and fails closed for missing information", () => {
  assert.deepEqual(assessLiquidity(["50000", "250000", null], 1), { liquidityUsd: 250000, guard: "SAFE" });
  assert.equal(assessLiquidity([null, "invalid"], 1).guard, "UNAVAILABLE");
  assert.equal(assessLiquidity(["250000"], null).guard, "UNAVAILABLE");
});
