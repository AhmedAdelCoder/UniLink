import type { Types } from 'mongoose';
import {
  REACTION_TYPES,
  emptyReactionCounts,
  type ReactionCounts,
  type ReactionType,
} from '../reaction.constants.js';

export interface PublicAuthor {
  id: string;
  fullName: string;
  photoUrl: string | null;
}

type CountsInput = Partial<ReactionCounts> | null | undefined;

// Only reactions that have at least one vote are returned,
// e.g. { like: 3, love: 2 }.
export const toReactionCounts = (counts: CountsInput) => {
  const base = { ...emptyReactionCounts(), ...(counts ?? {}) };
  const out: Partial<ReactionCounts> = {};
  for (const type of REACTION_TYPES) {
    if (base[type] > 0) out[type] = base[type];
  }
  return out;
};

// ---------------- Post ----------------
export interface PostSource {
  _id: Types.ObjectId;
  content: string;
  image_url?: string | null;
  image_urls?: string[] | null;
  skills_tags?: string[] | null;
  like_count: number;
  reaction_counts?: CountsInput;
  comment_count: number;
  share_count?: number | null;
  edited_at?: Date | null;
  created_at: Date;
}

export interface PostContext {
  author: PublicAuthor | null;
  myReaction: ReactionType | null;
}

// New posts keep image_urls; legacy posts only have image_url.
const toImageUrls = (post: PostSource): string[] =>
  post.image_urls?.length
    ? post.image_urls
    : post.image_url
      ? [post.image_url]
      : [];

export const toPostDto = (post: PostSource, ctx: PostContext) => {
  const images = toImageUrls(post);
  return {
    id: String(post._id),
    content: post.content,
    image_url: images[0] ?? null,
    image_urls: images,
    skills_tags: post.skills_tags ?? [],
    like_count: Math.max(0, post.like_count),
    comment_count: post.comment_count,
    share_count: post.share_count ?? 0,
    reaction_counts: toReactionCounts(post.reaction_counts),
    my_reaction: ctx.myReaction,
    liked_by_me: ctx.myReaction !== null,
    is_edited: post.edited_at != null,
    updated_at: post.edited_at ?? null,
    created_at: post.created_at,
    author: ctx.author,
  };
};

// ---------------- Comment ----------------
export interface CommentSource {
  _id: Types.ObjectId;
  post_id: Types.ObjectId;
  parent_comment_id?: Types.ObjectId | null;
  reply_to_comment_id?: Types.ObjectId | null;
  content: string;
  like_count: number;
  reaction_counts?: CountsInput;
  reply_count?: number | null;
  is_deleted?: boolean | null;
  edited_at?: Date | null;
  created_at: Date;
}

export interface CommentContext {
  author: PublicAuthor | null;
  myReaction: ReactionType | null;
  replyToUserName: string | null;
}

export const toCommentDto = (c: CommentSource, ctx: CommentContext) => {
  const deleted = c.is_deleted === true;
  return {
    id: String(c._id),
    post_id: String(c.post_id),
    parent_comment_id: c.parent_comment_id ? String(c.parent_comment_id) : null,
    reply_to_comment_id: c.reply_to_comment_id
      ? String(c.reply_to_comment_id)
      : null,
    reply_to_user_name: ctx.replyToUserName,
    content: deleted ? '' : c.content,
    is_deleted: deleted,
    like_count: Math.max(0, c.like_count),
    reaction_counts: toReactionCounts(c.reaction_counts),
    my_reaction: ctx.myReaction,
    liked_by_me: ctx.myReaction !== null,
    reply_count: c.reply_count ?? 0,
    is_edited: c.edited_at != null,
    updated_at: c.edited_at ?? null,
    created_at: c.created_at,
    author: deleted ? null : ctx.author,
  };
};