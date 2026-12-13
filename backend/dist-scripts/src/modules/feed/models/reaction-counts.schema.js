import { Schema } from 'mongoose';
const counter = () => ({ type: Number, default: 0, min: 0 });
export const reactionCountsSchema = new Schema({
    like: counter(),
    love: counter(),
    celebrate: counter(),
    support: counter(),
    insightful: counter(),
    funny: counter(),
}, { _id: false });
