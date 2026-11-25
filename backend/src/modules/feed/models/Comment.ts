import mongoose, { Schema, Types } from 'mongoose';
import type { ReactionCounts } from '../reaction.constants.js';
import { reactionCountsSchema } from './reaction-counts.schema.js';

export interface IComment {
  post_id: Types.ObjectId;
  author_id: string; // app-level ref -> PostgreSQL users.id
  parent_comment_id: Types.ObjectId | null; // always the top-level comment
  reply_to_comment_id: Types.ObjectId | null; // the comment actually replied to
  reply_to_user_id: string | null; // its author (name is resolved at read time)
  content: string;
  like_count: number; // total of all reactions — cache
  reaction_counts: ReactionCounts;
  reply_count: number; // cache, only meaningful on top-level comments
  is_deleted: boolean; // soft delete, only for top-level comments with replies
  edited_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const commentSchema = new Schema<IComment>(
  {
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
      required: function (this: IComment) {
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
  },
  {
    timestamps: {
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  }
);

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

export default mongoose.model<IComment>('Comment', commentSchema);