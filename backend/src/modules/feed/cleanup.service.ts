import { Types } from "mongoose";

import Post from "./models/Post.js";
import Like from "./models/Like.js";
import Comment from "./models/Comment.js";

//todo==========> Cleanup post resources (Batched & Retryable)
export const cleanupPostResources = async (
  postId: string | Types.ObjectId,
  batchSize = 500
): Promise<{
  commentsDeleted: number;
  commentLikesDeleted: number;
  postLikesDeleted: number;
  postDeleted: boolean;
}> => {
  const targetPostId = typeof postId === "string" ? new Types.ObjectId(postId) : postId;
  let totalCommentsDeleted = 0;
  let totalCommentLikesDeleted = 0;

  // 1. Delete all likes attached directly to the post
  const postLikesResult = await Like.deleteMany({ post_id: targetPostId });
  const postLikesDeleted = postLikesResult.deletedCount ?? 0;

  // 2. Clean up comments and comment likes in bounded batches
  // Streams batches to avoid loading all comment IDs into application memory
  while (true) {
    const commentBatch = await Comment.find({ post_id: targetPostId })
      .select("_id")
      .limit(batchSize)
      .lean();

    if (!commentBatch.length) {
      break;
    }

    const batchIds = commentBatch.map((comment) => comment._id);

    // Delete comment likes for this batch
    const commentLikesResult = await Like.deleteMany({
      comment_id: { $in: batchIds },
    });
    totalCommentLikesDeleted += commentLikesResult.deletedCount ?? 0;

    // Delete the comments in this batch
    const commentsResult = await Comment.deleteMany({
      _id: { $in: batchIds },
    });
    totalCommentsDeleted += commentsResult.deletedCount ?? 0;
  }

  // 3. Delete the tombstoned post record itself
  const deletedPost = await Post.findByIdAndDelete(targetPostId);

  return {
    commentsDeleted: totalCommentsDeleted,
    commentLikesDeleted: totalCommentLikesDeleted,
    postLikesDeleted,
    postDeleted: !!deletedPost,
  };
};
