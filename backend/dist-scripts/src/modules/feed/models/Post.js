import mongoose, { Schema } from 'mongoose';
import { reactionCountsSchema } from './reaction-counts.schema.js';
const cleanupStateSchema = new Schema({
    status: {
        type: String,
        enum: ['pending', 'cleaning', 'failed'],
        default: 'pending',
    },
    claimed_by: { type: String, default: null },
    claim_token: { type: String, default: null },
    lease_expires_at: { type: Date, default: null },
    attempt_count: { type: Number, default: 0 },
    last_error: { type: String, default: null },
    last_attempt_at: { type: Date, default: null },
    next_retry_at: { type: Date, default: null },
}, { _id: false });
const postSchema = new Schema({
    author_id: { type: String, required: true },
    // A plain repost (no thoughts) has no text, so content is only
    // required when the post is not a repost.
    content: {
        type: String,
        default: '',
        maxlength: 3000,
        required: function () {
            return !this.shared_post_id;
        },
    },
    image_url: { type: String, default: null }, // kept = first of image_urls
    image_urls: { type: [String], default: [] },
    skills_tags: [{ type: String }],
    like_count: { type: Number, default: 0, min: 0 }, // total of all reactions
    reaction_counts: {
        type: reactionCountsSchema,
        default: () => ({}),
    },
    comment_count: { type: Number, default: 0, min: 0 },
    share_count: { type: Number, default: 0, min: 0 },
    shared_post_id: {
        type: Schema.Types.ObjectId,
        ref: 'Post',
        default: null,
    },
    type: { type: String, enum: ['post', 'job'], default: 'post' },
    job_id: { type: String, default: null },
    edited_at: { type: Date, default: null },
    deleted_at: { type: Date, default: null },
    cleanup_state: {
        type: cleanupStateSchema,
        default: null,
    },
}, {
    timestamps: {
        createdAt: 'created_at',
        updatedAt: 'updated_at',
    },
});
postSchema.index({ author_id: 1, created_at: -1 });
postSchema.index({ created_at: -1, _id: -1 });
postSchema.index({ deleted_at: 1, created_at: -1, _id: -1 });
// Partial index for tombstoned posts undergoing or awaiting cleanup
postSchema.index({
    'cleanup_state.status': 1,
    'cleanup_state.next_retry_at': 1,
    'cleanup_state.lease_expires_at': 1,
}, {
    partialFilterExpression: {
        deleted_at: { $type: 'date' },
    },
});
export default mongoose.model('Post', postSchema);
