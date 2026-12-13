import { Types, type ClientSession } from "mongoose";
import prisma from "../../config/postgres.js";
import { AppError } from "../../utils/AppError.js";
import {
  runInTransaction,
  type TransactionOptions,
} from "../../utils/transaction.js";
import Post from "./models/Post.js";
import Like from "./models/Like.js";
import { toCommentDto, type CommentSource } from "./mappers/feed.mapper.js";
import type { ReactionType } from "./reaction.constants.js";
import { decodeCursor, encodeCursor } from "./cursor.js";
import {
  decrementPostCommentCount,
  decrementReplyCount,
  deleteCommentIfNoReplies,
  deleteLikesByCommentId,
  findCommentById,
  findCommentInPost,
  incrementReplyCountIfActive,
  incrementThreadReplyCount,
  insertComment,
  isPostActive,
  softDeleteComment,
  updateCommentContentIfOwner,
  deleteCommentDoc,
  findRepliesPage,
} from "./repositories/comment.repository.js";

type CreatedComment = CommentSource & { reply_to_user_id: string | null };

async function assertCanChangeComment(
  userId: string,
  commentId: string,
  session: ClientSession | null,
  action: "edit" | "delete",
) {
  const comment = await findCommentById(commentId, session ?? undefined);
  if (!comment || comment.is_deleted)
    throw new AppError("Comment not found", 404);
  if (!(await isPostActive(comment.post_id, session ?? undefined)))
    throw new AppError("Comment not found", 404);
  if (comment.author_id !== userId)
    throw new AppError(`You are not allowed to ${action} this comment`, 403);
  return comment;
}

export async function editComment(
  userId: string,
  commentId: string,
  input: { content: string },
) {
  const content = input.content.trim();
  if (!content || content.length > 1500)
    throw new AppError(
      "Comment content must be between 1 and 1500 characters",
      400,
    );
  await assertCanChangeComment(userId, commentId, null, "edit");
  const updated = await updateCommentContentIfOwner({
    commentId,
    authorId: userId,
    content,
    editedAt: new Date(),
  });
  if (!updated) throw new AppError("Comment not found", 404);

  const ids = [
    ...new Set(
      [updated.author_id, updated.reply_to_user_id].filter((id): id is string =>
        Boolean(id),
      ),
    ),
  ];
  const [users, like] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, fullName: true, photoUrl: true },
    }),
    Like.findOne({ user_id: userId, comment_id: commentId })
      .select("type")
      .lean(),
  ]);
  const authorMap = new Map(users.map((user) => [user.id, user]));
  return toCommentDto(updated, {
    author: authorMap.get(updated.author_id) ?? null,
    myReaction: like ? ((like.type ?? "like") as ReactionType) : null,
    replyToUserName: updated.reply_to_user_id
      ? (authorMap.get(updated.reply_to_user_id)?.fullName ?? null)
      : null,
  });
}

export async function deleteComment(
  userId: string,
  commentId: string,
  options?: TransactionOptions,
) {
  return runInTransaction(async (session) => {
    const comment = await assertCanChangeComment(
      userId,
      commentId,
      session,
      "delete",
    );
    let removedIds: string[] = [];
    let placeholder = false;
    const postId = String(comment.post_id);
    const parentId = comment.parent_comment_id
      ? String(comment.parent_comment_id)
      : null;
    const runFollowUp = async <T>(step: string, fn: () => Promise<T>) => {
      if (session) return await fn();
      try {
        return await fn();
      } catch (error) {
        console.error("[CommentDelete] Follow-up failed", {
          step,
          commentId,
          postId,
          parentId,
          removedIds,
          error,
        });
        return undefined;
      }
    };

    const hard = await deleteCommentIfNoReplies(
      commentId,
      session ?? undefined,
    );
    if (hard) {
      removedIds = [String(hard._id)];
      if (parentId) {
        const parent = await runFollowUp("decrementReplyCount", () =>
          decrementReplyCount(parentId, session ?? undefined),
        );
        if (parent?.is_deleted && parent.reply_count === 0) {
          const gone = await runFollowUp("deletePlaceholderParent", () =>
            deleteCommentIfNoReplies(parentId, session ?? undefined),
          );
          if (gone) removedIds.push(parentId);
        }
      }
      if (removedIds.length > 0)
        await runFollowUp("decrementPostCommentCount", () =>
          decrementPostCommentCount(
            postId,
            removedIds.length,
            session ?? undefined,
          ),
        );
      for (const removedId of removedIds)
        await runFollowUp("deleteLikesByCommentId", () =>
          deleteLikesByCommentId(removedId, session ?? undefined),
        );
    } else {
      const soft = await softDeleteComment(commentId, session ?? undefined);
      if (!soft) throw new AppError("Comment not found", 404);
      placeholder = true;
      if (soft.reply_count === 0) {
        const gone = await runFollowUp("deleteCommentIfNoReplies", () =>
          deleteCommentIfNoReplies(commentId, session ?? undefined),
        );
        if (gone) {
          removedIds = [String(gone._id)];
          placeholder = false;
        }
      }
      if (removedIds.length > 0)
        await runFollowUp("decrementPostCommentCount", () =>
          decrementPostCommentCount(
            postId,
            removedIds.length,
            session ?? undefined,
          ),
        );
      await runFollowUp("deleteLikesByCommentId", () =>
        deleteLikesByCommentId(commentId, session ?? undefined),
      );
    }
    return {
      id: String(commentId),
      deleted: true,
      placeholder,
      removed_ids: removedIds,
    };
  }, options);
}

export async function createComment(
  authorId: string,
  postId: string,
  input: {
    content: string;
    parent_comment_id?: string | null;
    reply_to_comment_id?: string | null;
  },
  options?: TransactionOptions,
) {
  const author = await prisma.user.findUnique({
    where: { id: authorId },
    select: { id: true, fullName: true, photoUrl: true },
  });
  if (!author) throw new AppError("Author not found", 404);

  const created = await runInTransaction(async (session) => {
    const postQuery = Post.findOne({ _id: postId, deleted_at: null }).select(
      "_id",
    );
    if (session) postQuery.session(session);
    const post = await postQuery;
    if (!post) throw new AppError("Post not found", 404);

    const targetId =
      input.reply_to_comment_id ?? input.parent_comment_id ?? null;
    let rootId: Types.ObjectId | null = null;
    let replyToCommentId: Types.ObjectId | null = null;
    let replyToUserId: string | null = null;
    let replyCountIncremented = false;

    if (targetId) {
      const target = await findCommentInPost(
        targetId,
        postId,
        session ?? undefined,
      );
      if (!target || target.is_deleted)
        throw new AppError("Parent comment not found", 404);
      if (!target.parent_comment_id) {
        rootId = target._id;
        const updatedRoot = await incrementReplyCountIfActive(
          rootId,
          postId,
          session ?? undefined,
        );
        if (!updatedRoot) throw new AppError("Parent comment not found", 404);
      } else {
        rootId = target.parent_comment_id;
        replyToCommentId = target._id;
        replyToUserId = target.author_id;
        const updatedRoot = await incrementThreadReplyCount(
          rootId,
          postId,
          session ?? undefined,
        );
        if (!updatedRoot) throw new AppError("Parent comment not found", 404);
      }
      replyCountIncremented = true;
    }

    let createdComment: Record<string, any> | null = null;
    const compensate = async (
      step: string,
      commentId: string | null,
      fn: () => Promise<unknown>,
    ) => {
      try {
        await fn();
      } catch (error) {
        console.error("[CommentCreate] Compensation failed", {
          step,
          commentId,
          postId,
          rootId: rootId ? String(rootId) : null,
          error,
        });
      }
    };

    try {
      createdComment = (await insertComment(
        {
          post_id: new Types.ObjectId(postId),
          author_id: authorId,
          parent_comment_id: rootId,
          reply_to_comment_id: replyToCommentId,
          reply_to_user_id: replyToUserId,
          content: input.content,
        },
        session ?? undefined,
      )) as Record<string, any> | null;
      if (!createdComment)
        throw new Error("Comment insert returned no document");
    } catch (error) {
      if (!session && replyCountIncremented && rootId) {
        await compensate("decrementReplyCount", null, () =>
          decrementReplyCount(rootId!, session ?? undefined),
        );
      }
      throw error;
    }

    let updatedPost;
    try {
      const postUpdateQuery = Post.findOneAndUpdate(
        { _id: postId, deleted_at: null },
        { $inc: { comment_count: 1 } },
        { returnDocument: "after", select: "_id" },
      );
      if (session) postUpdateQuery.session(session);
      updatedPost = await postUpdateQuery;
      if (!updatedPost) throw new AppError("Post not found", 404);
    } catch (error) {
      if (!session) {
        const commentId = String(createdComment._id);
        await compensate("deleteCommentDoc", commentId, () =>
          deleteCommentDoc(commentId, session ?? undefined),
        );
        if (replyCountIncremented && rootId) {
          await compensate("decrementReplyCount", commentId, () =>
            decrementReplyCount(rootId!, session ?? undefined),
          );
        }
      }
      throw error;
    }

    return createdComment as unknown as CreatedComment;
  }, options);

  let replyToUserName: string | null = null;
  if (created.reply_to_user_id) {
    const replyToUser = await prisma.user.findMany({
      where: { id: { in: [created.reply_to_user_id] } },
      select: { id: true, fullName: true, photoUrl: true },
    });
    replyToUserName =
      replyToUser.find((user) => user.id === created.reply_to_user_id)
        ?.fullName ?? null;
  }
  return toCommentDto(created, {
    author: {
      id: author.id,
      fullName: author.fullName,
      photoUrl: author.photoUrl,
    },
    myReaction: null,
    replyToUserName,
  });
}

export async function getReplies(
  viewerId: string,
  commentId: string,
  limit: number,
  cursor?: string,
) {
  const parent = await findCommentById(commentId);
  if (
    !parent ||
    parent.parent_comment_id ||
    !(await isPostActive(parent.post_id))
  )
    throw new AppError("Comment not found", 404);

  const after = cursor ? decodeCursor(cursor) : undefined;
  const rows = await findRepliesPage({
    parentId: commentId,
    after,
    limit: limit + 1,
  });
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const ids = page.map((row) => row._id);
  const userIds = [
    ...new Set(
      page.flatMap((row) =>
        [row.author_id, row.reply_to_user_id].filter((id): id is string =>
          Boolean(id),
        ),
      ),
    ),
  ];
  const [users, likes] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, fullName: true, photoUrl: true },
    }),
    ids.length
      ? Like.find({ user_id: viewerId, comment_id: { $in: ids } })
          .select("comment_id type")
          .lean()
      : Promise.resolve([]),
  ]);
  const userMap = new Map(users.map((user) => [user.id, user]));
  const reactionMap = new Map<string, ReactionType>(
    likes.map((like) => [
      String(like.comment_id),
      (like.type ?? "like") as ReactionType,
    ]),
  );
  const items = page.map((row) =>
    toCommentDto(row, {
      author: userMap.get(row.author_id) ?? null,
      myReaction: reactionMap.get(String(row._id)) ?? null,
      replyToUserName: row.reply_to_user_id
        ? (userMap.get(row.reply_to_user_id)?.fullName ?? null)
        : null,
    }),
  );
  const last = page[page.length - 1];
  return {
    items,
    next_cursor: hasMore && last ? encodeCursor(last) : null,
  };
}
