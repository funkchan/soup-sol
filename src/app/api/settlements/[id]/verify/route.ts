import { PublicKey } from "@solana/web3.js";
import { isSameOrigin, readJson, RequestError } from "@/lib/request-origin";
import { findPayment, PaymentError, rpcConnection } from "@/lib/settlement-server";
import { StoreLimitError, withStore } from "@/lib/store";
import { withVisitor } from "@/lib/visitor";
import { matchesPayment } from "@/lib/verify-settlement";

export const dynamic = "force-dynamic";

const verifyCooldowns = new Map<string, number>();

export function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(request)) return Response.json({ error: "A same-origin request is required." }, { status: 403 });
  return withVisitor(request, { write: true }, async () => {
    try {
      const { id } = await params;
      const body = await readJson(request);
      if (!body || typeof body !== "object" || ("demo" in body && typeof body.demo !== "boolean")) return Response.json({ error: "Invalid verification request." }, { status: 400 });
      const demo = "demo" in body && body.demo === true;
      const { settlement, references } = await withStore((circles) => ({
        settlement: findPayment(circles, id).settlement,
        references: circles.flatMap((circle) => circle.settlements.flatMap((entry) => entry.payment ? [entry.payment.reference] : [])),
      }));
      const payment = settlement.payment;
      if (!payment) throw new PaymentError("Prepare a payment first.", 409);
      if (demo && !payment.demoOnly) throw new PaymentError("Demo confirmation is disabled.", 403);
      if (!demo && payment.demoOnly) throw new PaymentError("Demo requests cannot be paid or verified on-chain.", 403);
      if (payment.status !== "PENDING") return Response.json({ status: payment.status, settlement });
      let signature: string | undefined;
      if (!demo) {
        const now = Date.now();
        for (const [reference, expiry] of verifyCooldowns) if (expiry <= now) verifyCooldowns.delete(reference);
        if (verifyCooldowns.has(payment.reference)) throw new PaymentError("Please wait before verifying again.", 429);
        if (verifyCooldowns.size >= 4096) throw new PaymentError("Verification is busy. Please try again later.", 429);
        verifyCooldowns.set(payment.reference, now + 3000);
        const connection = rpcConnection();
        const signatures = await connection.getSignaturesForAddress(new PublicKey(payment.reference), { limit: 20 }, "finalized");
        for (const candidate of signatures) {
          if (candidate.err || candidate.confirmationStatus !== "finalized") continue;
          const transaction = await connection.getParsedTransaction(candidate.signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
          if (!transaction) continue;
          const raw = await connection.getTransaction(candidate.signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
          if (raw && matchesPayment(transaction, settlement, raw, references)) { signature = candidate.signature; break; }
        }
        if (!signature) return Response.json({ status: "PENDING", settlement });
      }
      const updated = await withStore((circles) => {
        const { circle, settlement: current } = findPayment(circles, id);
        if (!current.payment || current.payment.reference !== payment.reference) throw new PaymentError("Payment request changed.", 409);
        if (current.payment.status === "PENDING") {
          if (signature && circles.some((entry) => entry.settlements.some((other) => other !== current && other.payment?.signature === signature))) throw new PaymentError("Transaction signature already used.", 409);
          current.payment.status = demo ? "DEMO" : "PAID";
          if (signature) {
            current.payment.signature = signature;
            current.payment.solscanUrl = `https://solscan.io/tx/${encodeURIComponent(signature)}`;
          }
          const split = circle.splits.find((entry) => entry.id === current.splitId);
          if (!split) throw new PaymentError("Split not found.", 409);
          split.status = "settled";
          if (current.goalId) {
            const goal = circle.goals.find((entry) => entry.id === current.goalId);
            if (!goal) throw new PaymentError("Pot not found.", 409);
            goal.savedUsd = Math.round((goal.savedUsd + current.amountUsd) * 100) / 100;
            if (demo) goal.demoSavedUsd = Math.round(((goal.demoSavedUsd ?? 0) + current.amountUsd) * 100) / 100;
          }
        }
        return current;
      }, true);
      return Response.json({ status: updated.payment?.status, settlement: updated });
  } catch (error) {
    if (error instanceof StoreLimitError) throw error;
    if (error instanceof PaymentError || error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status });
      if (error instanceof SyntaxError) return Response.json({ error: "Invalid JSON." }, { status: 400 });
      console.error("Settlement verification failed.");
      return Response.json({ error: "Verification is unavailable. Please try again." }, { status: 502 });
    }
  });
}
