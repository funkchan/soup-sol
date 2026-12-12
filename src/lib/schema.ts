export type Member = {
  id: string;
  name: string;
  initials: string;
  color: string;
  wallet: string;
};

export type Goal = {
  id: string;
  name: string;
  description: string;
  savedUsd: number;
  targetUsd: number;
  emoji: string;
  color: "peach" | "yellow" | "sage";
  contributors: string[];
  due: string;
};

export type Split = {
  id: string;
  name: string;
  emoji: string;
  paidBy: string;
  date: string;
  totalUsd: number;
  yourShareUsd: number;
  status: "unsettled" | "settled";
};

export type Settlement = {
  id: string;
  circleId: string;
  splitId: string;
  recipient: string;
  amountUsd: number;
  payment?: Payment;
};

export type Payment = {
  reference: string;
  mint: string | null;
  amount: string;
  decimals: number;
  symbol: string;
  quoteUsd: number;
  quotedAt: string;
  autoShielded: boolean;
  status: "PENDING" | "PAID" | "DEMO";
  signature?: string;
  solscanUrl?: string;
};
export type Circle = {
  id: string;
  name: string;
  description: string;
  emoji: string;
  members: Member[];
  goals: Goal[];
  splits: Split[];
  settlements: Settlement[];
};

export type Group = Circle;

// Public example addresses only. Replace these with verified member wallets before accepting payments.
const members: Member[] = [
  { id: "you", name: "You", initials: "Y", color: "#e5aa83", wallet: "11111111111111111111111111111111" },
  { id: "maya", name: "Maya", initials: "M", color: "#c5a5a1", wallet: "Vote111111111111111111111111111111111111111" },
  { id: "jules", name: "Jules", initials: "J", color: "#b3c5a7", wallet: "Stake11111111111111111111111111111111111111" },
  { id: "sam", name: "Sam", initials: "S", color: "#e8c77d", wallet: "Config1111111111111111111111111111111111111" },
];

export const circles: Circle[] = [
  {
    id: "sunday-table",
    name: "The Sunday Table",
    description: "Good food, better company.",
    emoji: "🍅",
    members,
    goals: [
      { id: "cabin", name: "A little cabin getaway", description: "A weekend away, all together.", savedUsd: 840, targetUsd: 1200, emoji: "🏡", color: "peach", contributors: ["you", "maya", "jules", "sam"], due: "September" },
      { id: "dinner", name: "The big dinner party", description: "For a table full of our favorite people.", savedUsd: 325, targetUsd: 500, emoji: "🍋", color: "yellow", contributors: ["you", "maya", "jules"], due: "August" },
      { id: "garden", name: "Our little herb garden", description: "A little green for the kitchen.", savedUsd: 120, targetUsd: 300, emoji: "🌿", color: "sage", contributors: ["you", "sam"], due: "October" },
    ],
    splits: [
      { id: "groceries", name: "Sunday dinner groceries", emoji: "🥕", paidBy: "maya", date: "Jul 21", totalUsd: 86.4, yourShareUsd: 21.6, status: "unsettled" },
      { id: "pizza", name: "Pizza night", emoji: "🍕", paidBy: "jules", date: "Jul 18", totalUsd: 64, yourShareUsd: 16, status: "unsettled" },
      { id: "flowers", name: "Flowers for the table", emoji: "🌼", paidBy: "sam", date: "Jul 14", totalUsd: 28, yourShareUsd: 7, status: "settled" },
    ],
    settlements: [
      { id: "groceries", circleId: "sunday-table", splitId: "groceries", recipient: members[1].wallet, amountUsd: 21.6 },
      { id: "pizza", circleId: "sunday-table", splitId: "pizza", recipient: members[2].wallet, amountUsd: 16 },
    ],
  },
  {
    id: "weekend-club",
    name: "Weekend Club",
    description: "A little fund for a lot of fun.",
    emoji: "🌞",
    members: [members[0], members[1], members[3]],
    goals: [
      { id: "roadtrip", name: "The long way home", description: "A road trip with no real itinerary.", savedUsd: 460, targetUsd: 1000, emoji: "🚙", color: "yellow", contributors: ["you", "maya", "sam"], due: "September" },
      { id: "picnic", name: "Park picnic fund", description: "Snacks, sunshine, and nowhere to be.", savedUsd: 95, targetUsd: 200, emoji: "🧺", color: "sage", contributors: ["you", "sam"], due: "August" },
    ],
    splits: [
      { id: "coffee", name: "Coffee for the crew", emoji: "☕", paidBy: "maya", date: "Jul 20", totalUsd: 24, yourShareUsd: 8, status: "unsettled" },
      { id: "tickets", name: "Outdoor movie tickets", emoji: "🎟️", paidBy: "sam", date: "Jul 12", totalUsd: 45, yourShareUsd: 15, status: "settled" },
    ],
    settlements: [
      { id: "coffee", circleId: "weekend-club", splitId: "coffee", recipient: members[1].wallet, amountUsd: 8 },
    ],
  },
];
