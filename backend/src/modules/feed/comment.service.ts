import type { ClientSession } from "mongoose";
import prisma from "../../config/postgres.js";
import { AppError } from "../../utils/AppError.js";
import {
  runInTransaction,
  type TransactionOptions,
} from "../../utils/transaction.js";
import Like from "./models/Like.js";
import { toCommentDto } from "./mappers/feed.mapper.js";
import type { ReactionType } from "./reaction.constants.js";
import {
  decrementPostCommentCount,
  decrementReplyCount,
  deleteCommentIfNoReplies,
  deleteLikesByCommentId,
  findCommentById,
  isPostActive,
  softDeleteComment,
  updateCommentContentIfOwner,
} from "./repositories/comment.repository.js";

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
    const runFollowUp = async <T>(
      step: string,
      fn: () => Promise<T>,
    ) => {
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
