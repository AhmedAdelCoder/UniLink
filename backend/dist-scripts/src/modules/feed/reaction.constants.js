export const REACTION_TYPES = [
    "like",
    "love",
    "celebrate",
    "support",
    "insightful",
    "funny",
];
export const DEFAULT_REACTION = "like";
export const emptyReactionCounts = () => ({
    like: 0,
    love: 0,
    celebrate: 0,
    support: 0,
    insightful: 0,
    funny: 0,
});
export const isReactionType = (value) => typeof value === "string" &&
    REACTION_TYPES.includes(value);
