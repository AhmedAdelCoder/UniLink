import { Types } from "mongoose";

import Post from "./models/Post.js";
import Like from "./models/Like.js";
import Comment from "./models/Comment.js";
import prisma from "../../config/postgres.js";

import type {
  CreatePostInput,
  UpdatePostInput,
} from "./feed.validation.js";

import { AppError } from "../../utils/AppError.js";
import { isMongoDuplicateKeyError } from "../../utils/isMongoDuplicateKeyError.js";
import { runInTransaction, TransactionOptions } from "../../utils/transaction.js";
import {
  runCleanupCycle,
  defaultWorkerConfig,
  cleanupTombstonedPost,
  getActiveWorkerConfig,
  generateWorkerId,
} from "./cleanup.worker.js";
import { toPostDto,toCommentDto } from "./mappers/feed.mapper.js";
import type { ReactionType } from "./reaction.constants.js";
import { decodeCursor, encodeCursor } from "./cursor.js";
import { applyCounterDeltas, restoreDeletedReaction } from "./repositories/reaction.repository.js";
import type { DeletedReaction, ReactionTarget } from "./repositories/reaction.repository.js";
import { resolveImages, imageFields } from "./post-images.js";

async function compensateLegacyUnlike(input: {
  userId: string;
  target: ReactionTarget;
  deletedLike: DeletedReaction;
  removedType: ReactionType;
}) {
  try {
    const restored = await restoreDeletedReaction({
      userId: input.userId,
      target: input.target,
      deleted: input.deletedLike,
    });
    if (!restored) {
      // A newer Like occupies this key. Keep it and apply the failed delete's
      // commutative delta so its later operation remains represented in counters.
      const snapshot = await applyCounterDeltas({
        target: input.target,
        deltas: { total: -1, byType: { [input.removedType]: -1 } },
        requireActive: false,
      });
      if (!snapshot) throw new AppError("Reaction target not found", 404);
    }
  } catch (error) {
    console.error("[Feed] Legacy unlike compensation failed", {
      userId: input.userId,
      target: input.target.kind,
      targetId: String(input.target.id),
      error,
    });
  }
}

//============= getFeed ===========
export const getFeed = async (
  viewerId: string,
  limit: number,
  cursor?: string
) => {
  const decodedCursor = cursor ? decodeCursor(cursor) : null;

  // Filter out deleted posts (supports legacy posts where deleted_at does not exist)
  const filter: Record<string, unknown> = {
    deleted_at: null,
  };

  if (decodedCursor) {
    filter.$or = [
      {
        created_at: {
          $lt: decodedCursor.date,
        },
      },
      {
        created_at: decodedCursor.date,
        _id: {
          $lt: decodedCursor.id,
        },
      },
    ];
  }

  const rows = await Post.find(filter)
    .sort({
      created_at: -1,
      _id: -1,
    })
    .limit(limit + 1)
    .lean();

  const hasMore = rows.length > limit;

  const posts = hasMore
    ? rows.slice(0, limit)
    : rows;

  const authorIds = [
    ...new Set(posts.map((post) => post.author_id)),
  ];

  const postIds = posts.map((post) => post._id);

  const [authors, myLikes] = await Promise.all([
    prisma.user.findMany({
      where: {
        id: {
          in: authorIds,
        },
      },
      select: {
        id: true,
        fullName: true,
        photoUrl: true,
      },
    }),

    Like.find({
      user_id: viewerId,
      post_id: {
        $in: postIds,
      },
    })
      .select("post_id type")
      .lean(),
  ]);

  const authorMap = new Map(
    authors.map((author) => [author.id, {
      id: author.id,
      fullName: author.fullName,
      photoUrl: author.photoUrl,
    }])
  );

  const reactionMap = new Map<string, ReactionType>(
    myLikes.map((like) => [
      String(like.post_id),
      (like.type ?? "like") as ReactionType,
    ])
  );

  const lastPost = posts[posts.length - 1];

  return {
    items: posts.map((post) =>
      toPostDto(post, {
        author: authorMap.get(post.author_id) ?? null,
        myReaction: reactionMap.get(String(post._id)) ?? null,
      })
    ),

    next_cursor:
      hasMore && lastPost
        ? encodeCursor(lastPost)
        : null,
  };
};

//!================== POST ========================
//todo========>Create Post
export const createPost = async (
  authorId: string,
  input: CreatePostInput
) => {
  const author = await prisma.user.findUnique({
    where: { id: authorId },
    select: { id: true, fullName: true, photoUrl: true },
  });

  if (!author) {
    throw new AppError("Author not found", 404);
  }

  const post = await Post.create({
    author_id: authorId,
    content: input.content,
    ...imageFields(resolveImages(input) ?? []),
    skills_tags: input.skills_tags,
    like_count: 0,
    comment_count: 0,
    deleted_at: null,
  });

  return toPostDto(post.toObject(), {
    author: { id: author.id, fullName: author.fullName, photoUrl: author.photoUrl },
    myReaction: null,
  });
};

//todo========> Update Post
export const updatePost = async (
  userId: string,
  postId: string,
  input: UpdatePostInput
) => {
  const post = await Post.findOne({ _id: postId, deleted_at: null }).select("author_id");

  if (!post) {
    throw new AppError("Post not found", 404);
  }

  if (post.author_id !== userId) {
    throw new AppError("You are not allowed to update this post", 403);
  }

  // Only the fields the client sent are written. Images always move together
  // (image_urls is the source of truth, image_url mirrors its first item).
  const setFields: Record<string, unknown> = { edited_at: new Date() };
  if (input.content !== undefined) setFields.content = input.content;
  if (input.skills_tags !== undefined) setFields.skills_tags = input.skills_tags;
  const images = resolveImages(input);
  if (images !== undefined) Object.assign(setFields, imageFields(images));

  const updatedPost = await Post.findOneAndUpdate(
    {
      _id: postId,
      author_id: userId,
      deleted_at: null,
    },
    {
      $set: setFields,
    },
    {
      returnDocument: "after",
      runValidators: true,
    }
  ).lean();

  if (!updatedPost) {
    throw new AppError("Post not found", 404);
  }

  const [author, like] = await Promise.all([
    prisma.user.findUnique({
      where: { id: updatedPost.author_id },
      select: { id: true, fullName: true, photoUrl: true },
    }),
    Like.findOne({ user_id: userId, post_id: postId })
      .select("type")
      .lean(),
  ]);

  return toPostDto(updatedPost, {
    author: author
      ? { id: author.id, fullName: author.fullName, photoUrl: author.photoUrl }
      : null,
    myReaction: like ? (like.type ?? "like") as ReactionType : null,
  });
};

//todo========> Like Post 
export const likePost = async (
  userId: string,
  postId: string,
  options?: TransactionOptions
) => {
  return runInTransaction(async (session) => {
    const postQuery = Post.findOne({ _id: postId, deleted_at: null }).select("_id");
    if (session) postQuery.session(session);
    const post = await postQuery;

    if (!post) {
      throw new AppError("Post not found", 404);
    }

    let createdLikeId: Types.ObjectId | null = null;
    try {
      if (session) {
        const [createdLike] = await Like.create(
          [{ user_id: userId, post_id: new Types.ObjectId(postId), type: "like" }],
          { session }
        );
        createdLikeId = createdLike._id;
      } else {
        const createdLike = await Like.create({
          user_id: userId,
          post_id: new Types.ObjectId(postId),
          type: "like",
        });
        createdLikeId = createdLike._id;
      }
    } catch (error: unknown) {
      if (isMongoDuplicateKeyError(error)) {
        throw new AppError("Post already liked", 409);
      }
      throw error;
    }

    // like_count is the total of all reactions; reaction_counts.like moves with it.
    let updatedPost;
    try {
      const updateQuery = Post.findOneAndUpdate(
        { _id: postId, deleted_at: null },
        { $inc: { like_count: 1, "reaction_counts.like": 1 } },
        {
          returnDocument: "after",
          select: "like_count",
        }
      );
      if (session) updateQuery.session(session);
      updatedPost = await updateQuery;
    } catch (err) {
      if (!session && createdLikeId) {
        await Like.deleteOne({ _id: createdLikeId, type: "like" }).catch(() => {});
      }
      throw err;
    }

    if (!updatedPost) {
      if (!session && createdLikeId) {
        await Like.deleteOne({ _id: createdLikeId, type: "like" }).catch(() => {});
      }
      throw new AppError("Post not found", 404);
    }

    return {
      liked: true,
      like_count: Math.max(0, updatedPost.like_count),
    };
  }, options);
};
//todo========> unlikePost 
export const unlikePost = async (
  userId: string,
  postId: string,
  options?: TransactionOptions
) => {
  return runInTransaction(async (session) => {
    const deleteQuery = Like.findOneAndDelete({
      user_id: userId,
      post_id: postId,
    });
    if (session) deleteQuery.session(session);
    const deletedLike = await deleteQuery;

    if (!deletedLike) {
      throw new AppError("Post not liked", 404);
    }

    // The removed Like may be any reaction type: decrement that type's counter.
    // Plain subtraction (no floor) so concurrent changes commute; reads clamp at 0.
    const removedType = (deletedLike.type ?? "like") as ReactionType;
    const deletedState: DeletedReaction = {
      type: removedType,
      revision: deletedLike.__v ?? 0,
      createdAt: deletedLike.created_at,
    };
    const typePath = `reaction_counts.${removedType}`;

    let updatedPost;
    try {
      const updateQuery = Post.findOneAndUpdate(
        { _id: postId },
        { $inc: { like_count: -1, [typePath]: -1 } },
        {
          returnDocument: "after",
          select: "like_count",
        }
      );
      if (session) updateQuery.session(session);
      updatedPost = await updateQuery;
      if (!updatedPost) throw new AppError("Post not found", 404);
    } catch (error) {
      if (!session) {
        await compensateLegacyUnlike({
          userId,
          target: { kind: "post", id: postId },
          deletedLike: deletedState,
          removedType,
        });
      }
      throw error;
    }

    return {
      liked: false,
      like_count: Math.max(0, updatedPost.like_count),
    };
  }, options);
};
export { cleanupPostResources } from "./cleanup.service.js";
export { editComment, deleteComment, createComment, getReplies } from "./comment.service.js";

//todo==========> Retry orphaned post cleanups (delegates to atomic leased worker cycle)
export const retryOrphanedPostCleanups = async (limit = 50): Promise<number> => {
  const summary = await runCleanupCycle({
    ...defaultWorkerConfig,
    batchSize: limit,
  });
  return summary.completedCount;
};

//todo==========> Delete Post (Staged Deletion)
export const deletePost = async (
  userId: string,
  postId: string
) => {
  const post = await Post.findOne({ _id: postId })
    .select("author_id deleted_at")
    .lean();

  // Fix F5: Treat null or missing deleted_at as active; reject if already deleted
  if (!post || Boolean(post.deleted_at)) {
    throw new AppError("Post not found", 404);
  }

  if (post.author_id !== userId) {
    throw new AppError(
      "You are not allowed to delete this post",
      403
    );
  }

  // Stage 1: Atomically soft-delete / tombstone the post
  // This makes the post immediately invisible to feed queries and mutations
  const markedPost = await Post.findOneAndUpdate(
    {
      _id: postId,
      author_id: userId,
      deleted_at: null,
    },
    {
      $set: {
        deleted_at: new Date(),
        cleanup_state: {
          status: 'pending',
          claimed_by: null,
          claim_token: null,
          lease_expires_at: null,
          attempt_count: 0,
          last_error: null,
          last_attempt_at: null,
          next_retry_at: new Date(),
        },
      },
    },
    {
      returnDocument: "after",
    }
  );

  if (!markedPost) {
    throw new AppError("Post not found", 404);
  }

  // Stage 2: Claim the tombstone and run the same leased cleanup path as the worker.
  const result = await cleanupTombstonedPost(markedPost._id, {
    ...getActiveWorkerConfig(),
    workerId: `api-${generateWorkerId()}`,
  });

  if (result.status === 'FAILED' || result.status === 'LEASE_LOST') {
    console.error(
      `[PostCleanup] Initial cleanup did not complete for deleted post ${postId}. Recovery worker will retry:`,
      {
        postId,
        status: result.status,
        error: result.error,
        attemptCount: result.attemptCount,
      }
    );
  } else if (result.status === 'SKIPPED_OWNED') {
    console.warn(
      `[PostCleanup] Cleanup for post ${postId} is already owned by another worker.`
    );
  }

  return {
    id: String(markedPost._id),
    deleted: true,
  };
};

//!============== Comment ===========================

//todo========> Like Comment 
export const likeComment = async (
  userId: string,
  commentId: string,
  options?: TransactionOptions
) => {
  return runInTransaction(async (session) => {
    // A soft-deleted comment, or a comment on a deleted post, cannot be liked.
    const commentQuery = Comment.findById(commentId).select("_id post_id is_deleted");
    if (session) commentQuery.session(session);
    const comment = await commentQuery;

    if (!comment || comment.is_deleted) {
      throw new AppError("Comment not found", 404);
    }

    const postQuery = Post.findOne({ _id: comment.post_id, deleted_at: null }).select("_id");
    if (session) postQuery.session(session);
    if (!(await postQuery)) {
      throw new AppError("Comment not found", 404);
    }

    let createdLikeId: Types.ObjectId | null = null;
    try {
      if (session) {
        const [createdLike] = await Like.create(
          [{ user_id: userId, comment_id: new Types.ObjectId(commentId), type: "like" }],
          { session }
        );
        createdLikeId = createdLike._id;
      } else {
        const createdLike = await Like.create({
          user_id: userId,
          comment_id: new Types.ObjectId(commentId),
          type: "like",
        });
        createdLikeId = createdLike._id;
      }
    } catch (error: unknown) {
      if (isMongoDuplicateKeyError(error)) {
        throw new AppError("Comment already liked", 409);
      }
      throw error;
    }

    let updatedComment;
    try {
      const updateQuery = Comment.findByIdAndUpdate(
        commentId,
        { $inc: { like_count: 1, "reaction_counts.like": 1 } },
        {
          returnDocument: "after",
          select: "like_count",
        }
      );
      if (session) updateQuery.session(session);
      updatedComment = await updateQuery;
    } catch (err) {
      if (!session && createdLikeId) {
        await Like.deleteOne({ _id: createdLikeId, type: "like" }).catch(() => {});
      }
      throw err;
    }

    if (!updatedComment) {
      if (!session && createdLikeId) {
        await Like.deleteOne({ _id: createdLikeId, type: "like" }).catch(() => {});
      }
      throw new AppError("Comment not found", 404);
    }

    return {
      liked: true,
      like_count: Math.max(0, updatedComment.like_count),
    };
  }, options);
};

//todo========> Unlike Comment 

export const unlikeComment = async (
  userId: string,
  commentId: string,
  options?: TransactionOptions
) => {
  return runInTransaction(async (session) => {
    const deleteQuery = Like.findOneAndDelete({
      user_id: userId,
      comment_id: commentId,
    });

    if (session) deleteQuery.session(session);

    const deletedLike = await deleteQuery;

    if (!deletedLike) {
      throw new AppError("Comment not liked", 404);
    }

    const removedType = (deletedLike.type ?? "like") as ReactionType;

    const deletedState: DeletedReaction = {
      type: removedType,
      revision: deletedLike.__v ?? 0,
      createdAt: deletedLike.created_at,
    };

    const typePath = `reaction_counts.${removedType}`;

    let updatedComment;

    try {
      const updateQuery = Comment.findByIdAndUpdate(
        commentId,
        {
          $inc: {
            like_count: -1,
            [typePath]: -1,
          },
        },
        {
          returnDocument: "after",
          select: "like_count",
        }
      );

      if (session) updateQuery.session(session);

      updatedComment = await updateQuery;

      if (!updatedComment) {
        throw new AppError("Comment not found", 404);
      }
    } catch (error) {
      if (!session) {
        await compensateLegacyUnlike({
          userId,
          target: { kind: "comment", id: commentId },
          deletedLike: deletedState,
          removedType,
        });
      }

      throw error;
    }

    return {
      liked: false,
      like_count: Math.max(0, updatedComment.like_count),
    };
  }, options);
};

//todo========> Get Comments 
export const getComments = async (
  viewerId: string,
  postId: string,
  limit: number,
  cursor?: string
) => {
  // Exclude deleted posts
  const post = await Post.findOne({ _id: postId, deleted_at: null }).select("_id");

  if (!post) {
    throw new AppError("Post not found", 404);
  }

  const decodedCursor = cursor ? decodeCursor(cursor) : null;

  // Top-level comments only
  const rows = await Comment.find(
    decodedCursor
      ? {
          post_id: postId,
          parent_comment_id: null,
          $or: [
            { created_at: { $gt: decodedCursor.date } },
            { created_at: decodedCursor.date, _id: { $gt: decodedCursor.id } },
          ],
        }
      : { post_id: postId, parent_comment_id: null }
  )
    .sort({ created_at: 1, _id: 1 })
    .limit(limit + 1)
    .lean();

  const hasMore = rows.length > limit;
  const topLevelComments = hasMore ? rows.slice(0, limit) : rows;
  const topLevelIds = topLevelComments.map((comment) => comment._id);

  // Replies for this page of top-level comments
  const replies = await Comment.find({
    post_id: postId,
    parent_comment_id: { $in: topLevelIds },
  })
    .sort({ created_at: 1, _id: 1 })
    .lean();

  const repliesByParent = new Map<string, typeof replies>();

  for (const reply of replies) {
    const key = String(reply.parent_comment_id);

    if (!repliesByParent.has(key)) {
      repliesByParent.set(key, []);
    }

    repliesByParent.get(key)!.push(reply);
  }

  const allComments = [...topLevelComments, ...replies];
  const allCommentIds = allComments.map((comment) => comment._id);

  const authorIds = [
    ...new Set([
      ...allComments.map((comment) => comment.author_id),
      ...allComments
        .map((comment) => comment.reply_to_user_id)
        .filter((id): id is string => id != null),
    ]),
  ];

  const [authors, likedComments] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: authorIds } },
      select: { id: true, fullName: true, photoUrl: true },
    }),

    allCommentIds.length
      ? Like.find({
          user_id: viewerId,
          comment_id: { $in: allCommentIds },
        })
          .select("comment_id type")
          .lean()
      : Promise.resolve([]),
  ]);

  const authorMap = new Map(authors.map((author) => [author.id, {
    id: author.id,
    fullName: author.fullName,
    photoUrl: author.photoUrl,
  }]));

  const reactionMap = new Map<string, ReactionType>(
    likedComments.map((like) => [
      String(like.comment_id),
      (like.type ?? "like") as ReactionType,
    ])
  );

  const toItem = (comment: (typeof allComments)[number], replyCount: number) =>
    toCommentDto(
      { ...comment, reply_count: replyCount },
      {
        author: authorMap.get(comment.author_id) ?? null,
        myReaction: reactionMap.get(String(comment._id)) ?? null,
        replyToUserName: comment.reply_to_user_id
          ? authorMap.get(comment.reply_to_user_id)?.fullName ?? null
          : null,
      }
    );

  const lastTopLevel = topLevelComments[topLevelComments.length - 1];

  return {
    items: topLevelComments.map((comment) => {
      const childReplies = repliesByParent.get(String(comment._id)) ?? [];
      return {
        ...toItem(comment, childReplies.length),
        replies: childReplies.map((reply) => toItem(reply, 0)),
      };
    }),

    next_cursor:
      hasMore && lastTopLevel ? encodeCursor(lastTopLevel) : null,
  };
};
