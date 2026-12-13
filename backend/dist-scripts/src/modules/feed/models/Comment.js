import mongoose, { Schema } from 'mongoose';
import { reactionCountsSchema } from './reaction-counts.schema.js';
const commentSchema = new Schema({
    post_id: {
        type: Schema.Types.ObjectId,
        ref: 'Post',
        required: true,
    },
    author_id: {
        type: String,
        required: true,
    },
    parent_comment_id: {
        type: Schema.Types.ObjectId,
        ref: 'Comment',
        default: null,
    },
    reply_to_comment_id: {
        type: Schema.Types.ObjectId,
        ref: 'Comment',
        default: null,
    },
    reply_to_user_id: {
        type: String,
        default: null,
    },
    // Soft delete blanks the content, so it is only required while alive.
    content: {
        type: String,
        default: '',
        maxlength: 1500,
        required: function () {
            return !this.is_deleted;
        },
    },
    like_count: {
        type: Number,
        default: 0,
        min: 0,
    },
    reaction_counts: {
        type: reactionCountsSchema,
        default: () => ({}),
    },
    reply_count: {
        type: Number,
        default: 0,
        min: 0,
    },
    is_deleted: {
        type: Boolean,
        default: false,
    },
    edited_at: {
        type: Date,
        default: null,
    },
}, {
    timestamps: {
        createdAt: 'created_at',
        updatedAt: 'updated_at',
    },
});
// Top-level comments of a post / replies of a post
commentSchema.index({
    post_id: 1,
    parent_comment_id: 1,
    created_at: 1,
});
commentSchema.index({
    post_id: 1,
    created_at: -1,
});
// GET /feed/comments/:commentId/replies — paginate by parent only
commentSchema.index({
    parent_comment_id: 1,
    created_at: 1,
    _id: 1,
});
export default mongoose.model('Comment', commentSchema);
