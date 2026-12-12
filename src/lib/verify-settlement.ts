import "server-only";
import { PublicKey, type ParsedTransactionWithMeta, type VersionedTransactionResponse } from "@solana/web3.js";
import type { Settlement } from "./schema";
import { amountInBaseUnits } from "./solana-pay";
import { associatedAddress } from "./settlement-server";
import { z } from "zod";

const transferInfo = z.object({
  destination: z.string(),
  source: z.string(),
  amount: z.string().regex(/^\d+$/).optional(),
  lamports: z.number().int().nonnegative().safe().optional(),
  tokenAmount: z.object({ amount: z.string().regex(/^\d+$/) }).optional(),
});

export function matchesPayment(transaction: ParsedTransactionWithMeta, settlement: Settlement, raw: VersionedTransactionResponse, knownReferences: string[]): boolean {
  const payment = settlement.payment;
  const meta = transaction.meta;
  if (!payment || !meta || meta.err) return false;
  const keys = transaction.transaction.message.accountKeys.map((key) => key.pubkey.toBase58());
  if (!keys.includes(payment.reference)) return false;
  const amount = amountInBaseUnits(payment.amount, payment.decimals);
  const message = raw.transaction.message;
  const rawKeys = message.version === "legacy" ? message.getAccountKeys() : message.getAccountKeys({ accountKeysFromLookups: raw.meta?.loadedAddresses });
  const rawAddresses = Array.from({ length: rawKeys.length }, (_, index) => rawKeys.get(index)?.toBase58());
  if (new Set(knownReferences.filter((reference) => rawAddresses.includes(reference))).size !== 1 || !rawAddresses.includes(payment.reference)) return false;
  const instructions = transaction.transaction.message.instructions;
  function hasTransfer(destination: string, program: string): boolean {
    return instructions.some((instruction, index) => {
      if (!("parsed" in instruction) || instruction.program !== program) return false;
      const compiled = message.compiledInstructions[index];
      if (!compiled || !compiled.accountKeyIndexes.some((keyIndex) => rawAddresses[keyIndex] === payment!.reference)) return false;
      const parsed = z.object({ type: z.enum(["transfer", "transferChecked"]), info: transferInfo }).safeParse(instruction.parsed);
      if (!parsed.success || parsed.data.info.destination !== destination) return false;
      const info = parsed.data.info;
      if (program === "system" && info.source === destination) return false;
      if (program === "spl-token") {
        const source = keys.indexOf(info.source);
        const sourceBalance = meta!.preTokenBalances?.find((balance) => balance.accountIndex === source && balance.mint === payment!.mint);
        if (source < 0 || !sourceBalance?.owner || sourceBalance.owner === settlement.recipient) return false;
      }
      const units = info.tokenAmount?.amount ?? info.amount ?? (info.lamports === undefined ? undefined : String(info.lamports));
      return units !== undefined && BigInt(units) >= amount;
    });
  }
  if (!payment.mint) {
    const index = keys.indexOf(settlement.recipient);
    if (index < 0 || !Number.isSafeInteger(meta.preBalances[index]) || !Number.isSafeInteger(meta.postBalances[index])) return false;
    return hasTransfer(settlement.recipient, "system") && BigInt(meta.postBalances[index]) - BigInt(meta.preBalances[index]) >= amount;
  }
  const destination = associatedAddress(new PublicKey(settlement.recipient), new PublicKey(payment.mint)).toBase58();
  const index = keys.indexOf(destination);
  if (index < 0) return false;
  const before = meta.preTokenBalances?.find((balance) => balance.accountIndex === index && balance.mint === payment.mint);
  const after = meta.postTokenBalances?.find((balance) => balance.accountIndex === index && balance.mint === payment.mint && balance.owner === settlement.recipient);
  if (!after || after.uiTokenAmount.decimals !== payment.decimals || (before && before.uiTokenAmount.decimals !== payment.decimals)) return false;
  return hasTransfer(destination, "spl-token") && BigInt(after.uiTokenAmount.amount) - BigInt(before?.uiTokenAmount.amount ?? "0") >= amount;
}
