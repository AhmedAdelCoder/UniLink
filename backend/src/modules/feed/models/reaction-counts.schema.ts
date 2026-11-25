import { Schema } from 'mongoose';
import type { ReactionCounts } from '../reaction.constants.js';

const counter = () => ({ type: Number, default: 0, min: 0 });

export const reactionCountsSchema = new Schema<ReactionCounts>(
  {
    like: counter(),
    love: counter(),
    celebrate: counter(),
    support: counter(),
    insightful: counter(),
    funny: counter(),
  },
  { _id: false }
);