import { AsyncLocalStorage } from "node:async_hooks";

export type VisitorMode =
  | { kind: "legacy" }
  | { kind: "seed" }
  | { kind: "session"; id: string };

export const visitorContext = new AsyncLocalStorage<VisitorMode>();

export function currentVisitor(): VisitorMode | undefined {
  return visitorContext.getStore();
}
