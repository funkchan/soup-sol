import { randomUUID } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import type { Circle, Goal, Member, Split } from "./schema";
import { goal, member, split } from "./store-schema";

const circleFields = z.object({ name: z.string().trim().min(1).max(100), description: z.string().max(500), emoji: z.string().min(1).max(32) });
const memberFields = member.omit({ id: true }).extend({
  wallet: z.string().max(44).refine((value) => {
    try { return new PublicKey(value).toBase58() === value; } catch { return false; }
  }, "Enter a valid Solana wallet address."),
});
const goalFields = goal.omit({ id: true, demoSavedUsd: true, savedUsd: true });
const splitFields = split.omit({ id: true, status: true });

export class MutationError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new MutationError(result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
  return result.data;
}

function syncSettlement(circle: Circle, item: Split) {
  const existing = circle.settlements.find((entry) => entry.splitId === item.id);
  const payer = circle.members.find((entry) => entry.id === item.paidBy);
  if (!payer) throw new MutationError("Choose a member of this circle as payer.");
  if (item.yourShareUsd > item.totalUsd) throw new MutationError("Your share cannot exceed the total.");
  if (existing) {
    existing.recipient = payer.wallet;
    existing.amountUsd = item.yourShareUsd;
  } else {
    circle.settlements.push({ id: randomUUID(), circleId: circle.id, splitId: item.id, recipient: payer.wallet, amountUsd: item.yourShareUsd });
  }
}

export function mutateCircles(circles: Circle[], method: "POST" | "PATCH" | "DELETE", id: string | undefined, parts: string[], input: unknown): Circle[] {
  if (!id) {
    if (method !== "POST" || parts.length) throw new MutationError("Invalid operation.");
    if (circles.length >= 50) throw new MutationError("Circle limit reached.");
    const data = parse(circleFields.extend({ member: memberFields }), input);
    circles.push({ id: randomUUID(), name: data.name, description: data.description, emoji: data.emoji, members: [{ id: randomUUID(), ...data.member }], goals: [], splits: [], settlements: [] });
    return circles;
  }
  const circle = circles.find((entry) => entry.id === id);
  if (!circle) throw new MutationError("Circle not found.", 404);
  const [collection, itemId] = parts;
  if (parts.length === 0) {
    if (method === "PATCH") Object.assign(circle, parse(circleFields, input));
    else if (method === "DELETE") {
      if (circles.length === 1) throw new MutationError("Keep at least one circle.");
      if (circle.settlements.some((settlement) => settlement.payment)) throw new MutationError("Cannot delete a circle with payment requests or receipts.");
      circles.splice(circles.indexOf(circle), 1);
    } else throw new MutationError("Invalid operation.");
    return circles;
  }
  if (parts.length > 2 || !["members", "goals", "splits"].includes(collection)) throw new MutationError("Unknown resource.", 404);
  if ((method === "POST") !== !itemId) throw new MutationError("Invalid operation.");
  if (method === "POST" && circle[collection as "members" | "goals" | "splits"].length >= 100) throw new MutationError("Resource limit reached.");
  if (method === "POST" && collection === "splits" && circle.settlements.length >= 500) throw new MutationError("Settlement limit reached.");

  if (collection === "members") {
    const current = circle.members.find((entry) => entry.id === itemId);
    if (method !== "POST" && !current) throw new MutationError("Member not found.", 404);
    if (method === "DELETE" && current) {
      if (circle.members.length === 1) throw new MutationError("Keep at least one member.");
      if (circle.splits.some((entry) => entry.paidBy === current.id)) throw new MutationError("Reassign this member's splits first.");
      circle.members.splice(circle.members.indexOf(current), 1);
      circle.goals.forEach((entry) => { entry.contributors = entry.contributors.filter((contributor) => contributor !== current.id); });
    } else {
      const data = parse(memberFields, input);
      if (current) {
        if (data.wallet !== current.wallet && circle.splits.some((entry) => entry.paidBy === current.id && circle.settlements.some((settlement) => settlement.splitId === entry.id && settlement.payment))) throw new MutationError("Cannot change a wallet with an existing payment request.");
        Object.assign(current, data);
        circle.splits.filter((entry) => entry.paidBy === current.id && circle.settlements.some((settlement) => settlement.splitId === entry.id)).forEach((entry) => syncSettlement(circle, entry));
      } else circle.members.push({ id: randomUUID(), ...data } satisfies Member);
    }
  } else if (collection === "goals") {
    const current = circle.goals.find((entry) => entry.id === itemId);
    if (method !== "POST" && !current) throw new MutationError("Pot not found.", 404);
    if (method === "DELETE" && current && circle.settlements.some((entry) => entry.goalId === current.id)) throw new MutationError("Cannot delete a pot with contributions.");
    if (method === "DELETE" && current) circle.goals.splice(circle.goals.indexOf(current), 1);
    else {
      const data = parse(goalFields, input);
      if (data.contributors.some((contributor) => !circle.members.some((entry) => entry.id === contributor))) throw new MutationError("Contributors must belong to this circle.");
      if (current) Object.assign(current, data);
      else circle.goals.push({ id: randomUUID(), savedUsd: 0, ...data } satisfies Goal);
    }
  } else {
    const current = circle.splits.find((entry) => entry.id === itemId);
    if (method !== "POST" && !current) throw new MutationError("Split not found.", 404);
    if (current && circle.settlements.some((settlement) => settlement.splitId === current.id && settlement.payment)) throw new MutationError("Cannot edit or delete a split with an existing payment request.");
    if (method === "DELETE" && current) {
      circle.splits.splice(circle.splits.indexOf(current), 1);
      circle.settlements = circle.settlements.filter((entry) => entry.splitId !== current.id);
    } else {
      const data = parse(splitFields, input);
      const updated = { id: current?.id ?? randomUUID(), status: current?.status ?? "unsettled", ...data } satisfies Split;
      syncSettlement(circle, updated);
      if (current) Object.assign(current, updated);
      else circle.splits.push(updated);
    }
  }
  return circles;
}
