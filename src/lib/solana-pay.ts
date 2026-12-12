import { PublicKey } from "@solana/web3.js";
import type { Settlement } from "./schema";

export function createSolanaPayUrl(settlement: Settlement, message: string): string {
  const payment = settlement.payment;
  if (!payment) throw new Error("Payment has not been prepared.");
  const recipient = new PublicKey(settlement.recipient);
  const params = new URLSearchParams({ amount: payment.amount });
  if (payment.mint) params.set("spl-token", payment.mint);
  params.set("reference", payment.reference);
  params.set("label", "SOUP");
  params.set("message", message);
  return `solana:${recipient.toBase58()}?${params.toString()}`;
}

export function amountInBaseUnits(amount: string, decimals: number): bigint {
  if (!/^\d+(?:\.\d+)?$/.test(amount)) throw new Error("Invalid payment amount.");
  const [whole, fraction = ""] = amount.split(".");
  if (fraction.length > decimals) throw new Error("Payment exceeds token precision.");
  const units = BigInt(whole) * BigInt(10) ** BigInt(decimals) + BigInt((fraction.padEnd(decimals, "0")) || "0");
  if (units <= BigInt(0) || units > BigInt("18446744073709551615")) throw new Error("Payment amount is out of range.");
  return units;
}
