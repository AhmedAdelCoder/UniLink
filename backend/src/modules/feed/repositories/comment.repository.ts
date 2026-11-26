import { Types, type ClientSession } from 'mongoose';
import Comment from '../models/Comment.js';
import Like from '../models/Like.js';
import Post from '../models/Post.js';
import { emptyReactionCounts } from '../reaction.constants.js';

type Id = string | Types.ObjectId;
type ReplyCursor = { date: Date; id: Types.ObjectId };

function objectId(id: Id): Types.ObjectId | null {
  if (id instanceof Types.ObjectId) return id;
  return typeof id === 'string' && /^[\da-f]{24}$/i.test(id) ? new Types.ObjectId(id) : null;
}

const withSession = (session?: ClientSession) => session ? { session } : {};

export async function findCommentById(id: Id, session?: ClientSession) {
  const _id = objectId(id);
  if (!_id) return null;
  return Comment.findById(_id, null, withSession(session)).lean().exec();
}

export async function isPostActive(postId: Id, session?: ClientSession): Promise<boolean> {
  const _id = objectId(postId);
  if (!_id) return false;
  return (await Post.exists({ _id, deleted_at: null }).session(session ?? null).exec()) !== null;
}

export async function updateCommentContentIfOwner(
  input: { commentId: Id; authorId: string; content: string; editedAt: Date },
  session?: ClientSession,
) {
  const _id = objectId(input.commentId);
  if (!_id) return null;
  return Comment.findOneAndUpdate(
    { _id, author_id: input.authorId, is_deleted: { $ne: true } },
    { $set: { content: input.content, edited_at: input.editedAt } },
    { ...withSession(session), returnDocument: 'after', runValidators: true },
  ).lean().exec();
}

export async function deleteCommentIfNoReplies(commentId: Id, session?: ClientSession) {
  const _id = objectId(commentId);
  if (!_id) return null;
  return Comment.findOneAndDelete(
    { _id, reply_count: { $not: { $gt: 0 } } },
    withSession(session),
  ).lean().exec();
}

export async function softDeleteComment(commentId: Id, session?: ClientSession) {
  const _id = objectId(commentId);
  if (!_id) return null;
  return Comment.findOneAndUpdate(
    { _id, is_deleted: { $ne: true } },
    { $set: { is_deleted: true, content: '', like_count: 0, reaction_counts: emptyReactionCounts() } },
    { ...withSession(session), returnDocument: 'after' },
  ).lean().exec();
}

export async function incrementReplyCountIfActive(parentId: Id, postId: Id, session?: ClientSession) {
  const _id = objectId(parentId);
  const post_id = objectId(postId);
  if (!_id || !post_id) return null;
  return Comment.findOneAndUpdate(
    { _id, post_id, parent_comment_id: null, is_deleted: { $ne: true } },
    { $inc: { reply_count: 1 } },
    { ...withSession(session), returnDocument: 'after', updatePipeline: true },
  ).lean().exec();
}

export async function decrementReplyCount(parentId: Id, session?: ClientSession) {
  const _id = objectId(parentId);
  if (!_id) return null;
  return Comment.findOneAndUpdate(
    { _id },
    [{ $set: { reply_count: { $max: [0, { $subtract: [{ $ifNull: ['$reply_count', 0] }, 1] }] } } }],
    { ...withSession(session), returnDocument: 'after', updatePipeline: true },
  ).lean().exec();
}

export async function deleteLikesByCommentId(commentId: Id, session?: ClientSession): Promise<number> {
  const comment_id = objectId(commentId);
  if (!comment_id) return 0;
  const result = await Like.deleteMany({ comment_id }, withSession(session)).exec();
  return result.deletedCount;
}

export async function decrementPostCommentCount(postId: Id, by: number, session?: ClientSession): Promise<boolean> {
  const _id = objectId(postId);
  if (!_id || !Number.isInteger(by) || by <= 0) return false;
  const result = await Post.updateOne(
    { _id },
    [{ $set: { comment_count: { $max: [0, { $subtract: [{ $ifNull: ['$comment_count', 0] }, by] }] } } }],
    { ...withSession(session), updatePipeline: true },
  ).exec();
  return result.matchedCount > 0;
}

export async function findRepliesPage(
  input: { parentId: Id; after?: ReplyCursor; limit: number },
  session?: ClientSession,
) {
  const parent_comment_id = objectId(input.parentId);
  if (!parent_comment_id) return [];
  const filter: Record<string, unknown> = { parent_comment_id };
  if (input.after) {
    filter.$or = [
      { created_at: { $gt: input.after.date } },
      { created_at: input.after.date, _id: { $gt: input.after.id } },
    ];
  }
  return Comment.find(filter, null, withSession(session))
    .sort({ created_at: 1, _id: 1 })
    .limit(input.limit)
    .lean()
    .exec();
}
