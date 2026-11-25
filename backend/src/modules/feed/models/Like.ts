import mongoose, { Schema, Types } from 'mongoose';
import {
  REACTION_TYPES,
  DEFAULT_REACTION,
  type ReactionType,
} from  '../reaction.constants.js'; 

export interface ILike {
  user_id: string; // app-level ref -> PostgreSQL users.id
  post_id: Types.ObjectId | null;
  comment_id: Types.ObjectId | null;
  type: ReactionType;
  created_at: Date;
}

const likeSchema = new Schema<ILike>(
  {
    user_id: {
      type: String,
      required: true,
    },
    post_id: {
      type: Schema.Types.ObjectId,
      ref: 'Post',
      default: null,
    },
    comment_id: {
      type: Schema.Types.ObjectId,
      ref: 'Comment',
      default: null,
    },
    type: {
      type: String,
      enum: REACTION_TYPES,
      default: DEFAULT_REACTION,
      required: true,
    },
  },
  {
    timestamps: {
      createdAt: 'created_at',
      updatedAt: false,
    },
  }
);

// Exactly one of post_id / comment_id must be set
likeSchema.pre('validate', function () {
  const hasPost = this.post_id != null;
  const hasComment = this.comment_id != null;

  if (hasPost === hasComment) {
    throw new Error(
      'Like must reference exactly one of post_id or comment_id'
    );
  }
});

// One reaction per user per post
likeSchema.index(
  { user_id: 1, post_id: 1 },
  {
    unique: true,
    partialFilterExpression: {
      post_id: { $type: 'objectId' },
    },
  }
);

// One reaction per user per comment
likeSchema.index(
  { user_id: 1, comment_id: 1 },
  {
    unique: true,
    partialFilterExpression: {
      comment_id: { $type: 'objectId' },
    },
  }
);

// Who-reacted list (all types), newest first.
// Also serves post cleanup (post_id is the first key).
likeSchema.index(
  { post_id: 1, created_at: -1, _id: -1 },
  {
    partialFilterExpression: {
      post_id: { $type: 'objectId' },
    },
  }
);

// Who-reacted list filtered by type
likeSchema.index(
  { post_id: 1, type: 1, created_at: -1, _id: -1 },
  {
    partialFilterExpression: {
      post_id: { $type: 'objectId' },
    },
  }
);

// Comment cleanup
likeSchema.index(
  { comment_id: 1 },
  {
    partialFilterExpression: {
      comment_id: { $type: 'objectId' },
    },
  }
);

export default mongoose.model<ILike>('Like', likeSchema);