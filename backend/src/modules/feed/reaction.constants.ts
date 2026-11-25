export const REACTION_TYPES = [
  "like",
  "love",
  "celebrate",
  "support",
  "insightful",
  "funny",
] as const;

export type ReactionType = (typeof REACTION_TYPES)[number];

export const DEFAULT_REACTION: ReactionType = "like";

export type ReactionCounts = Record<ReactionType, number>;

export const emptyReactionCounts = (): ReactionCounts => ({
  like: 0,
  love: 0,
  celebrate: 0,
  support: 0,
  insightful: 0,
  funny: 0,
});

export const isReactionType = (value: unknown): value is ReactionType =>
  typeof value === "string" &&
  (REACTION_TYPES as readonly string[]).includes(value);