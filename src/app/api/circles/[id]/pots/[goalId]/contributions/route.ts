import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isSameOrigin, readJson, RequestError } from "@/lib/request-origin";
import { PaymentError } from "@/lib/settlement-server";
import { StoreLimitError, withStore } from "@/lib/store";
import { withVisitor } from "@/lib/visitor";

export const dynamic = "force-dynamic";

const contributionSchema = z.object({
  memberId: z.string().min(1).max(128),
  amountUsd: z.number().finite().positive().max(1000000).refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, "Use whole cents."),
});

export function POST(request: Request, { params }: { params: Promise<{ id: string; goalId: string }> }) {
  if (!isSameOrigin(request)) return Response.json({ error: "A same-origin request is required." }, { status: 403 });
  return withVisitor(request, { write: true }, async () => {
    try {
      const input = contributionSchema.safeParse(await readJson(request));
      if (!input.success) return Response.json({ error: "Choose a custodian and a positive amount in whole cents." }, { status: 400 });
      const { id, goalId } = await params;
      const result = await withStore((circles) => {
        const circle = circles.find((entry) => entry.id === id);
        const goal = circle?.goals.find((entry) => entry.id === goalId);
        const member = circle?.members.find((entry) => entry.id === input.data.memberId);
        if (!circle || !goal || !member) throw new PaymentError("Circle, pot, or custodian not found.", 404);
        if (circle.splits.length >= 100 || circle.settlements.length >= 500) throw new PaymentError("Contribution limit reached.", 409);
        const splitId = randomUUID();
        const settlementId = randomUUID();
        circle.splits.push({ id: splitId, name: `Pitch in: ${goal.name}`, emoji: goal.emoji, paidBy: member.id, date: new Date().toLocaleDateString("en-US"), totalUsd: input.data.amountUsd, yourShareUsd: input.data.amountUsd, status: "unsettled" });
        circle.settlements.push({ id: settlementId, circleId: circle.id, splitId, goalId, recipient: member.wallet, amountUsd: input.data.amountUsd });
        return { circles, splitId };
      }, true);
      return Response.json(result, { status: 201 });
    } catch (error) {
      if (error instanceof StoreLimitError) throw error;
      if (error instanceof PaymentError || error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status });
      if (error instanceof SyntaxError) return Response.json({ error: "Invalid JSON." }, { status: 400 });
      console.error("Could not create pot contribution:", error);
      return Response.json({ error: "Could not create contribution." }, { status: 500 });
    }
  });
}
