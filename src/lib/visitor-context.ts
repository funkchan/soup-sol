import { AsyncLocalStorage } from "node:async_hooks";

export type VisitorMode =
  | { kind: "legacy" }
  | { kind: "seed" }
  | { kind: "session"; id: string };

export const visitorContext = new AsyncLocalStorage<VisitorMode>();

export function currentVisitor(): VisitorMode | undefined {
  return visitorContext.getStore();
}

export function legacyStoreAllowed(): boolean {
  if (process.env.SOUP_SESSION_ISOLATION === "1") return false;
  if (process.env.NODE_ENV === "production") return false;
  return process.env.NODE_TEST_CONTEXT === "child" || process.env.NODE_TEST_CONTEXT === "child-v8";
}
