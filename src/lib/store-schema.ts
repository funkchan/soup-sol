import { z } from "zod";

export const member = z.object({
  id: z.string().min(1).max(128), name: z.string().min(1).max(100), initials: z.string().min(1).max(16),
  color: z.string().min(1).max(64), wallet: z.string().min(1).max(64),
});
export const goal = z.object({
  id: z.string().min(1).max(128), name: z.string().min(1).max(100), description: z.string().max(500),
  savedUsd: z.number().finite().nonnegative(), targetUsd: z.number().finite().positive().max(1000000),
  emoji: z.string().min(1).max(32), color: z.enum(["peach", "yellow", "sage"]),
  contributors: z.array(z.string().max(128)).max(100), due: z.string().max(100),
  demoSavedUsd: z.number().finite().nonnegative().optional(),
});
export const split = z.object({
  id: z.string().min(1).max(128), name: z.string().min(1).max(100), emoji: z.string().min(1).max(32),
  paidBy: z.string().min(1).max(128), date: z.string().max(100), totalUsd: z.number().finite().positive().max(1000000),
  yourShareUsd: z.number().finite().positive().max(1000000), status: z.enum(["unsettled", "settled"]),
});
const settlement = z.object({
  id: z.string().min(1).max(128), circleId: z.string().min(1).max(128), splitId: z.string().min(1).max(128),
  recipient: z.string().min(1).max(64), amountUsd: z.number().finite().positive().max(1000000),
  goalId: z.string().max(128).optional(),
  payment: z.object({
    reference: z.string().min(1).max(64), mint: z.string().min(1).max(64).nullable(),
    amount: z.string().max(64).regex(/^\d+(?:\.\d+)?$/), decimals: z.number().int().min(0).max(18),
    symbol: z.string().min(1).max(64), quoteUsd: z.number().positive(), quotedAt: z.string().max(64),
    autoShielded: z.boolean(), shieldedFrom: z.string().max(64).optional(), demoOnly: z.boolean().optional(), guard: z.enum(["SAFE", "CAUTION"]).optional(), simulatedQuote: z.boolean().optional(), status: z.enum(["PENDING", "PAID", "DEMO"]), signature: z.string().max(128).optional(), solscanUrl: z.url().max(512).optional(),
  }).optional(),
});
export const circleSchema = z.object({
  id: z.string().min(1).max(128), name: z.string().min(1).max(100), description: z.string().max(500), emoji: z.string().min(1).max(32),
  members: z.array(member).min(1), goals: z.array(goal), splits: z.array(split), settlements: z.array(settlement),
});
export const storeSchema = z.array(circleSchema);
