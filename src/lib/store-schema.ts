import { z } from "zod";

export const member = z.object({
  id: z.string().min(1), name: z.string().min(1), initials: z.string().min(1),
  color: z.string().min(1), wallet: z.string().min(1),
});
export const goal = z.object({
  id: z.string().min(1), name: z.string().min(1), description: z.string(),
  savedUsd: z.number().finite().nonnegative(), targetUsd: z.number().finite().positive(),
  emoji: z.string().min(1), color: z.enum(["peach", "yellow", "sage"]),
  contributors: z.array(z.string()), due: z.string(),
  demoSavedUsd: z.number().finite().nonnegative().optional(),
});
export const split = z.object({
  id: z.string().min(1), name: z.string().min(1), emoji: z.string().min(1),
  paidBy: z.string().min(1), date: z.string(), totalUsd: z.number().finite().positive(),
  yourShareUsd: z.number().finite().positive(), status: z.enum(["unsettled", "settled"]),
});
const settlement = z.object({
  id: z.string().min(1), circleId: z.string().min(1), splitId: z.string().min(1),
  recipient: z.string().min(1), amountUsd: z.number().finite().positive(),
  goalId: z.string().optional(),
  payment: z.object({
    reference: z.string().min(1), mint: z.string().min(1).nullable(),
    amount: z.string().regex(/^\d+(?:\.\d+)?$/), decimals: z.number().int().min(0).max(18),
    symbol: z.string().min(1), quoteUsd: z.number().positive(), quotedAt: z.string(),
    autoShielded: z.boolean(), shieldedFrom: z.string().optional(), demoOnly: z.boolean().optional(), guard: z.enum(["SAFE", "CAUTION"]).optional(), simulatedQuote: z.boolean().optional(), status: z.enum(["PENDING", "PAID", "DEMO"]), signature: z.string().optional(), solscanUrl: z.url().optional(),
  }).optional(),
});
export const circleSchema = z.object({
  id: z.string().min(1), name: z.string().min(1), description: z.string(), emoji: z.string().min(1),
  members: z.array(member).min(1), goals: z.array(goal), splits: z.array(split), settlements: z.array(settlement),
});
export const storeSchema = z.array(circleSchema);
