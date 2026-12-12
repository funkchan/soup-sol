import { ACTIONS_CORS_HEADERS, createActionHeaders } from "@solana/actions";

export const actionHeaders = {
  ...createActionHeaders({ headers: ACTIONS_CORS_HEADERS, chainId: "mainnet" }),
  "X-Action-Version": "2.4.2",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization,Accept-Encoding,X-Accept-Action-Version,X-Accept-Blockchain-Ids",
};
