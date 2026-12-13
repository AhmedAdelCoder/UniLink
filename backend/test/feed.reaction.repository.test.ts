import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { join } from 'node:path';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as repo from '../src/modules/feed/repositories/reaction.repository.js';
import Like from '../src/modules/feed/models/Like.js';
import Post from '../src/modules/feed/models/Post.js';
import Comment from '../src/modules/feed/models/Comment.js';
import type { ReactionType } from '../src/modules/feed/reaction.constants.js';
import { isMongoDuplicateKeyError } from '../src/utils/isMongoDuplicateKeyError.js';

describe('feed reaction repository with real MongoDB', () => {
  let server: MongoMemoryServer;

  before(async () => {
    server = await MongoMemoryServer.create({
      binary: { downloadDir: join(process.cwd(), '.cache', 'mongodb-binaries') },
      instance: { ip: '127.0.0.1' },
    });
    await mongoose.connect(server.getUri(), {
      dbName: 'unilink-feed-reaction-repository-tests',
    });
    await Promise.all([Like.init(), Post.init(), Comment.init()]);
  });
  beforeEach(async () => {
    await Promise.all([
      Like.deleteMany({}),
      Post.deleteMany({}),
      Comment.deleteMany({}),
    ]);
  });
  after(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });

  const post = (extra: Record<string, unknown> = {}) =>
    Post.create({ author_id: 'author', content: 'post', ...extra });
  const comment = (postId: Types.ObjectId, extra: Record<string, unknown> = {}) =>
    Comment.create({ post_id: postId, author_id: 'author', content: 'comment', ...extra });
  const postTarget = (doc: { _id: Types.ObjectId }): repo.ReactionTarget => ({ kind: 'post', id: doc._id });
  const commentTarget = (doc: { _id: Types.ObjectId }): repo.ReactionTarget => ({ kind: 'comment', id: doc._id });

  it('inserts, keeps and changes a post reaction with a single Like document', async () => {
    const p = await post();
    const target = postTarget(p);
    assert.equal((await repo.upsertReaction({ userId: 'u1', target, type: 'love' }))?.previous, null);
    const stored = await Like.findOne({ user_id: 'u1' }).lean();
    assert.equal(stored?.type, 'love');
    assert.equal(String(stored?.post_id), p.id);
    assert.ok(stored?.comment_id == null);
    assert.ok(stored?.created_at instanceof Date);
    assert.equal((await repo.upsertReaction({ userId: 'u1', target, type: 'love' }))?.previous, 'love');
    assert.equal((await repo.upsertReaction({ userId: 'u1', target, type: 'funny' }))?.previous, 'love');
    assert.equal(await Like.countDocuments({ user_id: 'u1' }), 1);
    assert.equal((await Like.findOne({ user_id: 'u1' }).lean())?.type, 'funny');
  });

  it('upserts comment reactions without touching post reactions', async () => {
    const p = await post();
    const c = await comment(p._id);
    await repo.upsertReaction({ userId: 'u1', target: commentTarget(c), type: 'support' });
    await repo.upsertReaction({ userId: 'u1', target: postTarget(p), type: 'like' });
    const onComment = await Like.findOne({ comment_id: c._id }).lean();
    assert.equal(onComment?.type, 'support');
    assert.ok(onComment?.post_id == null);
    assert.equal(await Like.countDocuments({ user_id: 'u1' }), 2);
  });

  it('keeps reactions independent per user', async () => {
    const p = await post();
    await repo.upsertReaction({ userId: 'u1', target: postTarget(p), type: 'like' });
    await repo.upsertReaction({ userId: 'u2', target: postTarget(p), type: 'celebrate' });
    assert.equal(await Like.countDocuments({ post_id: p._id }), 2);
  });

  it('keeps one Like document when the same user reacts concurrently', async () => {
    const p = await post();
    const types: ReactionType[] = ['like', 'love', 'celebrate', 'support', 'insightful', 'funny'];
    const results = await Promise.allSettled(
      types.map((type) => repo.upsertReaction({ userId: 'u1', target: postTarget(p), type })),
    );
    assert.ok(results.some((r) => r.status === 'fulfilled'));
    for (const r of results) {
      if (r.status === 'rejected') assert.ok(isMongoDuplicateKeyError(r.reason), String(r.reason));
    }
    assert.equal(await Like.countDocuments({ user_id: 'u1', post_id: p._id }), 1);
  });

  it('returns null for invalid ids and rejects invalid types', async () => {
    assert.equal(await repo.upsertReaction({ userId: 'u1', target: { kind: 'post', id: 'bad' }, type: 'like' }), null);
    const p = await post();
    await assert.rejects(
      repo.upsertReaction({ userId: 'u1', target: postTarget(p), type: 'nope' as ReactionType }),
      TypeError,
    );
    assert.equal(await Like.countDocuments({}), 0);
  });

  it('deletes a reaction and returns its type, then null', async () => {
    const p = await post();
    await repo.upsertReaction({ userId: 'u1', target: postTarget(p), type: 'insightful' });
    assert.equal((await repo.deleteReaction({ userId: 'u1', target: postTarget(p) }))?.type, 'insightful');
    assert.equal(await repo.deleteReaction({ userId: 'u1', target: postTarget(p) }), null);
    assert.equal(await repo.deleteReaction({ userId: 'u1', target: { kind: 'post', id: 'bad' } }), null);
  });

  it('treats a legacy like without a type as like', async () => {
    const p = await post();
    await Like.collection.insertOne({ user_id: 'u1', post_id: p._id, comment_id: null, created_at: new Date() } as any);
    assert.equal(await repo.findReactionType('u1', postTarget(p)), 'like');
    assert.equal((await repo.upsertReaction({ userId: 'u1', target: postTarget(p), type: 'love' }))?.previous, 'like');
    assert.equal((await repo.deleteReaction({ userId: 'u1', target: postTarget(p) }))?.type, 'love');
  });

  it('restores the previous reaction state', async () => {
    const p = await post();
    const target = postTarget(p);
    await repo.upsertReaction({ userId: 'u1', target, type: 'like' });
    const change = await repo.upsertReaction({ userId: 'u1', target, type: 'funny' });
    assert.ok(change);
    assert.equal(await repo.rollbackReaction({
      userId: 'u1', target, previous: 'like', expectedRevision: change!.revision,
    }), true);
    assert.equal(await repo.findReactionType('u1', target), 'like');
    const current = await Like.findOne({ user_id: 'u1' }).lean();
    assert.equal(await repo.rollbackReaction({
      userId: 'u1', target, previous: null, expectedRevision: current!.__v,
    }), true);
    assert.equal(await repo.findReactionType('u1', target), null);
  });

  it('does not roll back over a newer same-user reaction', async () => {
    const p = await post();
    const target = postTarget(p);
    const first = await repo.upsertReaction({ userId: 'u1', target, type: 'love' });
    const newer = await repo.upsertReaction({ userId: 'u1', target, type: 'funny' });
    assert.ok(first && newer);
    assert.equal(await repo.rollbackReaction({
      userId: 'u1', target, previous: first!.previous, expectedRevision: first!.revision,
    }), false);
    assert.equal(await repo.findReactionType('u1', target), 'funny');
  });

  it('re-creates a deleted reaction only when no newer reaction exists', async () => {
    const p = await post();
    const target = postTarget(p);
    await repo.upsertReaction({ userId: 'u1', target, type: 'celebrate' });
    const deleted = await repo.deleteReaction({ userId: 'u1', target });
    assert.ok(deleted);
    assert.equal(await repo.findReactionType('u1', target), null);
    assert.equal(await repo.restoreDeletedReaction({ userId: 'u1', target, deleted: deleted! }), true);
    assert.equal(await repo.findReactionType('u1', target), 'celebrate');
    assert.equal(await Like.countDocuments({ user_id: 'u1' }), 1);

    const nextDelete = await repo.deleteReaction({ userId: 'u1', target });
    assert.ok(nextDelete);
    await repo.upsertReaction({ userId: 'u1', target, type: 'funny' });
    assert.equal(await repo.restoreDeletedReaction({ userId: 'u1', target, deleted: nextDelete! }), false);
    assert.equal(await repo.findReactionType('u1', target), 'funny');
  });

  it('adds a first reaction to both counters', async () => {
    const p = await post();
    const snap = await repo.applyCounterDeltas({
      target: postTarget(p),
      deltas: { total: 1, byType: { love: 1 } },
      requireActive: true,
    });
    assert.equal(snap?.like_count, 1);
    assert.equal(snap?.reaction_counts?.love, 1);
    assert.equal((await Post.findById(p._id))?.like_count, 1);
  });

  it('moves a type change without changing the total', async () => {
    const p = await post({ like_count: 2, reaction_counts: { like: 1, love: 1 } });
    const snap = await repo.applyCounterDeltas({
      target: postTarget(p),
      deltas: { total: 0, byType: { like: -1, funny: 1 } },
      requireActive: true,
    });
    assert.equal(snap?.like_count, 2);
    assert.equal(snap?.reaction_counts?.like, 0);
    assert.equal(snap?.reaction_counts?.funny, 1);
    assert.equal(snap?.reaction_counts?.love, 1);
  });

  it('clamps returned snapshots while keeping stored deltas unfloored', async () => {
    const p = await post();
    const snap = await repo.applyCounterDeltas({
      target: postTarget(p),
      deltas: { total: -1, byType: { love: -1 } },
      requireActive: false,
    });
    assert.equal(snap?.like_count, 0);
    assert.equal(snap?.reaction_counts?.love, 0);
    const stored = await Post.findById(p._id).lean();
    assert.equal(stored?.like_count, -1);
    assert.equal(stored?.reaction_counts?.love, -1);
  });

    it('lets counter deltas commute so out-of-order delivery cannot desync the counters', async () => {
    // One user: PUT love and PUT funny race. The type change (love -> funny) can reach the
    // counters BEFORE the first reaction's +1. The end state must still be one funny reaction.
    const p = await post();
    const target = postTarget(p);
    await repo.applyCounterDeltas({
      target,
      deltas: { total: 0, byType: { love: -1, funny: 1 } },
      requireActive: true,
    });
    const snap = await repo.applyCounterDeltas({
      target,
      deltas: { total: 1, byType: { love: 1 } },
      requireActive: true,
    });
    assert.equal(snap?.like_count, 1);
    assert.equal(snap?.reaction_counts?.love ?? 0, 0);
    assert.equal(snap?.reaction_counts?.funny, 1);
  });

  it('works on a legacy post that has no reaction_counts field', async () => {
    const { insertedId } = await Post.collection.insertOne({
      author_id: 'author', content: 'legacy', like_count: 0, comment_count: 0, deleted_at: null,
    } as any);
    const snap = await repo.applyCounterDeltas({
      target: { kind: 'post', id: insertedId },
      deltas: { total: 1, byType: { love: 1 } },
      requireActive: true,
    });
    assert.equal(snap?.like_count, 1);
    assert.equal(snap?.reaction_counts?.love, 1);
  });

  it('applies 50 concurrent increments atomically', async () => {
    const p = await post();
    await Promise.all(
      Array.from({ length: 50 }, () =>
        repo.applyCounterDeltas({
          target: postTarget(p),
          deltas: { total: 1, byType: { love: 1 } },
          requireActive: true,
        }),
      ),
    );
    const stored = await Post.findById(p._id).lean();
    assert.equal(stored?.like_count, 50);
    assert.equal(stored?.reaction_counts?.love, 50);
  });

  it('respects requireActive for tombstoned posts and soft-deleted comments', async () => {
    const dead = await post({ deleted_at: new Date(), like_count: 1, reaction_counts: { like: 1 } });
    const deltas = { total: -1, byType: { like: -1 } } as const;
    assert.equal(await repo.applyCounterDeltas({ target: postTarget(dead), deltas, requireActive: true }), null);
    assert.equal((await repo.applyCounterDeltas({ target: postTarget(dead), deltas, requireActive: false }))?.like_count, 0);

    const p = await post();
    const gone = await comment(p._id, { is_deleted: true, content: '' });
    assert.equal(
      await repo.applyCounterDeltas({ target: commentTarget(gone), deltas: { total: 1, byType: { like: 1 } }, requireActive: true }),
      null,
    );
    assert.ok(
      await repo.applyCounterDeltas({ target: commentTarget(gone), deltas: { total: 0, byType: {} }, requireActive: false }),
    );
  });

  it('returns the current counters when there is nothing to change', async () => {
    const p = await post({ like_count: 3, reaction_counts: { like: 3 } });
    const snap = await repo.applyCounterDeltas({
      target: postTarget(p),
      deltas: { total: 0, byType: {} },
      requireActive: true,
    });
    assert.equal(snap?.like_count, 3);
    assert.equal(snap?.reaction_counts?.like, 3);
  });

  it('rejects invalid deltas and returns null for missing or invalid ids', async () => {
    const p = await post();
    await assert.rejects(
      repo.applyCounterDeltas({ target: postTarget(p), deltas: { total: 1, byType: { nope: 1 } as any }, requireActive: true }),
      TypeError,
    );
    await assert.rejects(
      repo.applyCounterDeltas({ target: postTarget(p), deltas: { total: 1.5, byType: {} }, requireActive: true }),
      TypeError,
    );
    const none = { total: 1, byType: { like: 1 } } as const;
    assert.equal(await repo.applyCounterDeltas({ target: postTarget({ _id: new Types.ObjectId() }), deltas: none, requireActive: true }), null);
    assert.equal(await repo.applyCounterDeltas({ target: { kind: 'post', id: 'bad' }, deltas: none, requireActive: true }), null);
  });

  it('reports whether a reaction target is active', async () => {
    const p = await post();
    const dead = await post({ deleted_at: new Date() });
    const live = await comment(p._id);
    const softDeleted = await comment(p._id, { is_deleted: true, content: '' });
    const onDead = await comment(dead._id);
    assert.equal(await repo.isReactionTargetActive(postTarget(p)), true);
    assert.equal(await repo.isReactionTargetActive(postTarget(dead)), false);
    assert.equal(await repo.isReactionTargetActive({ kind: 'post', id: new Types.ObjectId() }), false);
    assert.equal(await repo.isReactionTargetActive(commentTarget(live)), true);
    assert.equal(await repo.isReactionTargetActive(commentTarget(softDeleted)), false);
    assert.equal(await repo.isReactionTargetActive(commentTarget(onDead)), false);
    assert.equal(await repo.isReactionTargetActive({ kind: 'comment', id: 'bad' }), false);
  });
});
