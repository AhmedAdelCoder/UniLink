import { z } from "zod";
import { Types } from "mongoose";
import { REACTION_TYPES } from "./reaction.constants.js";


const objectIdSchema = z.string().refine(
  (value) => Types.ObjectId.isValid(value),
  { message: "Invalid id" }
);



export const MAX_POST_IMAGES = 10;

// Why: only http(s) URLs may be stored; clients render them directly.
const imageUrlSchema = z.url().refine(
  (value) => value.length <= 2048 && /^https?:\/\//i.test(value),
  { message: "Image URL must be an http(s) URL of at most 2048 characters" },
);

const imageUrlsSchema = z.array(imageUrlSchema).max(MAX_POST_IMAGES);

export const getFeedQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().optional(),
});

//============== part post ===============
export const createPostSchema = z.object({
  content: z.string().trim().min(1).max(3000),
  image_url: imageUrlSchema.nullish(),
  image_urls: imageUrlsSchema.optional(),
  skills_tags: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
});
// ================= Update Post =================

export const updatePostSchema = z
  .object({
    content: z.string().trim().min(1).max(3000).optional(),
    image_url: imageUrlSchema.nullable().optional(),
    image_urls: imageUrlsSchema.optional(),
    skills_tags: z.array(z.string().trim().min(1).max(30)).max(10).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });
//=========== part Likes ==============
export const postIdParamSchema = z.object({
  postId: objectIdSchema,
});

// ============ part Comments ==============

export const createCommentSchema = z.object({
  content: z.string().trim().min(1).max(1500),
  parent_comment_id: objectIdSchema.nullish(),
  reply_to_comment_id: objectIdSchema.nullish(),
});

export const updateCommentSchema = z.object({
  content: z.string().trim().min(1).max(1500),
});

export const getRepliesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(5),
  cursor: z.string().optional(),
});

export const getCommentsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().optional(),
});

// ============ postIdParamSchema ==============

export const commentIdParamSchema = z.object({
  commentId: objectIdSchema,
});

export type CommentIdParam = z.infer<
  typeof commentIdParamSchema
>;

export type CreatePostInput = z.infer<typeof createPostSchema>;
export type GetFeedQuery = z.infer<typeof getFeedQuerySchema>;
export type PostIdParam = z.infer<typeof postIdParamSchema>;
export type CreateCommentInput = z.infer<typeof createCommentSchema>;
export type GetCommentsQuery = z.infer<typeof getCommentsQuerySchema>;
export type UpdateCommentInput = z.infer<typeof updateCommentSchema>;
export type GetRepliesQuery = z.infer<typeof getRepliesQuerySchema>;
export const setReactionSchema = z.object({
  type: z.enum(REACTION_TYPES),
});

export type SetReactionInput = z.infer<typeof setReactionSchema>;
export const getReactionsQuerySchema = z.object({
  type: z.enum(REACTION_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().optional(),
});

export type GetReactionsQuery = z.infer<typeof getReactionsQuerySchema>;
export type UpdatePostInput = z.infer<typeof updatePostSchema>;
