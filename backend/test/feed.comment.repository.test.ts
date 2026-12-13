import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { join } from 'node:path';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as repository from '../src/modules/feed/repositories/comment.repository.js';
import { REACTION_TYPES } from '../src/modules/feed/reaction.constants.js';
import Like from '../src/modules/feed/models/Like.js';
import Post from '../src/modules/feed/models/Post.js';
import Comment from '../src/modules/feed/models/Comment.js';

describe('feed comment repository with real MongoDB', () => {
  let server: MongoMemoryServer;
  before(async () => {
    server = await MongoMemoryServer.create({ binary: { downloadDir: join(process.cwd(), '.cache', 'mongodb-binaries') }, instance: { ip: '127.0.0.1' } });
    await mongoose.connect(server.getUri(), { dbName: 'unilink-feed-comment-repository-tests' });
    await Promise.all([Like.init(), Post.init(), Comment.init()]);
  });
  beforeEach(async () => { await Promise.all([Like.deleteMany({}), Post.deleteMany({}), Comment.deleteMany({})]); });
  after(async () => { await mongoose.disconnect(); await server?.stop(); });

  async function post(extra: Record<string, unknown> = {}) {
    return Post.create({ author_id: 'author', content: 'post', ...extra });
  }
  async function comment(postId: Types.ObjectId, extra: Record<string, unknown> = {}) {
    return Comment.create({ post_id: postId, author_id: 'author', content: 'comment', ...extra });
  }

  it('finds comments, returns null for missing and invalid ids', async () => {
    const p = await post(); const c = await comment(p._id);
    assert.equal((await repository.findCommentById(c.id))?._id.toString(), c.id);
    assert.equal(await repository.findCommentById(new Types.ObjectId()), null);
    assert.equal(await repository.findCommentById('invalid'), null);
  });

  it('checks active, tombstoned, missing, and invalid post ids', async () => {
    const active = await post();
    const tombstoned = await post({ deleted_at: new Date() });
    assert.equal(await repository.isPostActive(active.id), true);
    assert.equal(await repository.isPostActive(tombstoned.id), false);
    assert.equal(await repository.isPostActive(new Types.ObjectId()), false);
    assert.equal(await repository.isPostActive('invalid'), false);
  });

  it('finds a comment within its post and returns null for wrong, missing, or invalid ids', async () => {
    const p = await post(); const other = await post(); const c = await comment(p._id);
    assert.equal((await repository.findCommentInPost(c.id, p.id))?._id.toString(), c.id);
    assert.equal(await repository.findCommentInPost(c.id, other.id), null);
    assert.equal(await repository.findCommentInPost(new Types.ObjectId(), p.id), null);
    assert.equal(await repository.findCommentInPost('invalid', p.id), null);
  });

  it('increments thread reply counts for top-level comments including placeholders only', async () => {
    const p = await post(); const other = await post(); const active = await comment(p._id);
    assert.equal((await repository.incrementThreadReplyCount(active.id, p.id))?.reply_count, 1);
    const placeholder = await comment(p._id, { is_deleted: true, content: '', reply_count: 2 });
    assert.equal((await repository.incrementThreadReplyCount(placeholder.id, p.id))?.reply_count, 3);
    const reply = await comment(p._id, { parent_comment_id: active._id });
    assert.equal(await repository.incrementThreadReplyCount(reply.id, p.id), null);
    assert.equal(await repository.incrementThreadReplyCount(active.id, other.id), null);
    assert.equal(await repository.incrementThreadReplyCount(new Types.ObjectId(), p.id), null);
  });

  it('inserts a plain comment object and deletes it by id', async () => {
    const p = await post();
    const created = await repository.insertComment({
      post_id: p._id,
      author_id: 'author',
      parent_comment_id: null,
      reply_to_comment_id: null,
      reply_to_user_id: null,
      content: 'plain object',
    });
    assert.ok(created);
    assert.equal(typeof (created as any).toObject, 'undefined');
    assert.equal((created as any).content, 'plain object');
    assert.equal((created as any).author_id, 'author');
    assert.equal(await repository.deleteCommentDoc((created as any)._id), true);
    assert.equal(await repository.deleteCommentDoc((created as any)._id), false);
    assert.equal(await repository.deleteCommentDoc('invalid'), false);
  });

  it('updates content only for the owner and rejects invalid length', async () => {
    const p = await post(); const c = await comment(p._id); const editedAt = new Date('2026-01-01T00:00:00Z');
    const updated = await repository.updateCommentContentIfOwner({ commentId: c.id, authorId: 'author', content: 'updated', editedAt });
    assert.equal(updated?.content, 'updated'); assert.equal(updated?.edited_at?.toISOString(), editedAt.toISOString());
    assert.equal(await repository.updateCommentContentIfOwner({ commentId: c.id, authorId: 'other', content: 'no', editedAt }), null);
    assert.equal((await Comment.findById(c._id))?.content, 'updated');
    await Comment.updateOne({ _id: c._id }, { $set: { is_deleted: true, content: '' } });
    assert.equal(await repository.updateCommentContentIfOwner({ commentId: c.id, authorId: 'author', content: 'no', editedAt }), null);
    const live = await comment(p._id);
    await assert.rejects(repository.updateCommentContentIfOwner({ commentId: live.id, authorId: 'author', content: 'x'.repeat(1501), editedAt }));
  });

  it('atomically deletes only comments without replies, including a missing count', async () => {
    const p = await post();
    const zero = await comment(p._id, { reply_count: 0 });
    assert.equal((await repository.deleteCommentIfNoReplies(zero.id))?._id.toString(), zero.id);
    const missingCount = await comment(p._id);
    await Comment.collection.updateOne({ _id: missingCount._id }, { $unset: { reply_count: '' } });
    assert.equal((await repository.deleteCommentIfNoReplies(missingCount.id))?._id.toString(), missingCount.id);
    const replies = await comment(p._id, { reply_count: 2 });
    assert.equal(await repository.deleteCommentIfNoReplies(replies.id), null);
    assert.ok(await Comment.findById(replies._id));
  });

  it('keeps parent deletion and reply increment consistent under a race', async () => {
    const p = await post();
    for (let i = 0; i < 20; i++) {
      const parent = await comment(p._id, { reply_count: 0 });
      const [deleted, incremented] = await Promise.all([
        repository.deleteCommentIfNoReplies(parent.id),
        repository.incrementReplyCountIfActive(parent.id, p.id),
      ]);
      if (deleted) assert.equal(incremented, null);
      else { assert.equal(incremented?.reply_count, 1); assert.equal((await Comment.findById(parent._id))?.reply_count, 1); }
    }
  });

  it('soft deletes content and reaction counts while preserving reply fields', async () => {
    const p = await post(); const parent = await comment(p._id, { reply_count: 3 });
    const c = await comment(p._id, { parent_comment_id: parent._id, reply_to_comment_id: parent._id, reply_to_user_id: 'author', like_count: 8, reaction_counts: { like: 2, love: 1 } });
    const deleted = await repository.softDeleteComment(c.id);
    assert.equal(deleted?.content, ''); assert.equal(deleted?.like_count, 0); assert.equal(deleted?.is_deleted, true);
    assert.deepEqual(deleted?.reaction_counts, Object.fromEntries(REACTION_TYPES.map((type) => [type, 0])));
    assert.equal(deleted?.parent_comment_id?.toString(), parent.id); assert.equal(deleted?.reply_to_comment_id?.toString(), parent.id);
    assert.equal(await repository.softDeleteComment(c.id), null);
  });

  it('increments only active top-level comments belonging to the post', async () => {
    const p = await post(); const other = await post(); const parent = await comment(p._id);
    assert.equal((await repository.incrementReplyCountIfActive(parent.id, p.id))?.reply_count, 1);
    assert.equal(await repository.incrementReplyCountIfActive(parent.id, other.id), null);
    const reply = await comment(p._id, { parent_comment_id: parent._id });
    assert.equal(await repository.incrementReplyCountIfActive(reply.id, p.id), null);
    const deleted = await comment(p._id, { is_deleted: true, content: '' });
    assert.equal(await repository.incrementReplyCountIfActive(deleted.id, p.id), null);
    assert.equal(await repository.incrementReplyCountIfActive(new Types.ObjectId(), p.id), null);
  });

  it('decrements reply counts to a floor of zero, including deleted parents', async () => {
    const p = await post(); const c = await comment(p._id, { reply_count: 2 });
    assert.equal((await repository.decrementReplyCount(c.id))?.reply_count, 1);
    await Comment.updateOne({ _id: c._id }, { $set: { is_deleted: true, content: '', reply_count: 0 } });
    assert.equal((await repository.decrementReplyCount(c.id))?.reply_count, 0);
    assert.equal(await repository.decrementReplyCount(new Types.ObjectId()), null);
  });

  it('deletes only likes targeting the requested comment', async () => {
    const p = await post(); const c1 = await comment(p._id); const c2 = await comment(p._id);
    await Like.create([{ user_id: 'c1', comment_id: c1._id }, { user_id: 'c2', comment_id: c2._id }, { user_id: 'p', post_id: p._id }]);
    assert.equal(await repository.deleteLikesByCommentId(c1.id), 1);
    assert.equal(await Like.countDocuments({ comment_id: c2._id }), 1); assert.equal(await Like.countDocuments({ post_id: p._id }), 1);
    assert.equal(await repository.deleteLikesByCommentId('invalid'), 0);
  });

  it('decrements post comment counts with a zero floor even on tombstoned posts', async () => {
    const p = await post({ comment_count: 3, deleted_at: new Date() });
    assert.equal(await repository.decrementPostCommentCount(p.id, 2), true);
    assert.equal((await Post.findById(p._id))?.comment_count, 1);
    assert.equal(await repository.decrementPostCommentCount(p.id, 9), true);
    assert.equal((await Post.findById(p._id))?.comment_count, 0);
    assert.equal(await repository.decrementPostCommentCount(p.id, 0), false);
    assert.equal(await repository.decrementPostCommentCount(p.id, -1), false);
    assert.equal(await repository.decrementPostCommentCount(new Types.ObjectId(), 1), false);
  });

  it('pages replies oldest first with stable id ordering and cursor continuity', async () => {
    const p = await post(); const parent = await comment(p._id); const other = await comment(p._id);
    const date = new Date('2025-01-01T00:00:00Z');
    const ids = [new Types.ObjectId('000000000000000000000101'), new Types.ObjectId('000000000000000000000102'), new Types.ObjectId('000000000000000000000103')];
    for (const id of ids) await Comment.create({ _id: id, post_id: p._id, author_id: 'author', parent_comment_id: parent._id, content: 'reply', created_at: date });
    await comment(p._id, { parent_comment_id: other._id, created_at: new Date(date.getTime() - 1000) });
    const first = await repository.findRepliesPage({ parentId: parent.id, limit: 2 });
    assert.deepEqual(first.map((item) => item._id.toString()), ids.slice(0, 2).map(String));
    const second = await repository.findRepliesPage({ parentId: parent.id, after: { date: first[1].created_at, id: first[1]._id }, limit: 2 });
    assert.deepEqual(second.map((item) => item._id.toString()), ids.slice(2).map(String));
    assert.equal((await repository.findRepliesPage({ parentId: parent.id, after: { date: second[0].created_at, id: second[0]._id }, limit: 2 })).length, 0);
  });
});
