import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { join } from 'node:path';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import {
  removeCommentReaction,
  removePostReaction,
  setCommentReaction,
  setPostReaction,
} from '../src/modules/feed/reaction.service.js';
import { unlikeComment, unlikePost, likePost } from '../src/modules/feed/feed.service.js';

import Comment from '../src/modules/feed/models/Comment.js';
import Like from '../src/modules/feed/models/Like.js';
import Post from '../src/modules/feed/models/Post.js';
import { REACTION_TYPES } from '../src/modules/feed/reaction.constants.js';
import { applyCounterDeltas } from '../src/modules/feed/repositories/reaction.repository.js';
import { isMongoDuplicateKeyError } from '../src/utils/isMongoDuplicateKeyError.js';
import { isTransactionSupported } from '../src/utils/transaction.js';

const binary = { downloadDir: join(process.cwd(), '.cache', 'mongodb-binaries') };

const post = (extra: Record<string, unknown> = {}) =>
  Post.create({ author_id: 'author', content: 'post', ...extra });
const comment = (postId: Types.ObjectId, extra: Record<string, unknown> = {}) =>
  Comment.create({ post_id: postId, author_id: 'author', content: 'comment', ...extra });

async function appError(promise: Promise<unknown>, statusCode: number, message: string) {
  await assert.rejects(
    promise,
    (error: any) =>
      error?.name === 'AppError' && error.statusCode === statusCode && error.message === message,
  );
}

// Counters must always equal what the Like documents say.
async function assertConsistent(kind: 'post' | 'comment', id: Types.ObjectId) {
  const stored: any =
    kind === 'post' ? await Post.findById(id).lean() : await Comment.findById(id).lean();
  const field = kind === 'post' ? 'post_id' : 'comment_id';
  const rows = await Like.aggregate([
    { $match: { [field]: id } },
    { $group: { _id: '$type', n: { $sum: 1 } } },
  ]);
  const tally: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    tally[row._id ?? 'like'] = row.n;
    total += row.n;
  }
  assert.equal(stored.like_count, total, `${kind} like_count must equal the Like documents`);
  for (const type of REACTION_TYPES) {
    assert.equal(
      stored.reaction_counts?.[type] ?? 0,
      tally[type] ?? 0,
      `${kind} reaction_counts.${type} must equal the Like documents`,
    );
  }
}

const failingQuery = (failure: Error) => () =>
  ({
    select() { return this; },
    lean() { return this; },
    session() { return this; },
    exec: async () => { throw failure; },
    then: (resolve: (value: never) => unknown, reject: (error: Error) => unknown) =>
      Promise.reject(failure).then(resolve, reject),
  }) as any;

function holdAndFailFirstCounterUpdate(model: any) {
  const original = model.findOneAndUpdate;
  let signalStarted!: () => void;
  let release!: () => void;
  let calls = 0;
  const started = new Promise<void>((resolve) => { signalStarted = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const failure = new Error('first counter update failed');

  mock.method(model, 'findOneAndUpdate', function (...args: any[]) {
    if (calls++ > 0) return original.apply(model, args);
    return {
      select() { return this; },
      lean() { return this; },
      exec: async () => {
        signalStarted();
        await gate;
        throw failure;
      },
    } as any;
  });

  return { started, release, failure };
}

function defineScenarios() {
  it('sets a first reaction on a post', async () => {
    const p = await post();
    const result = await setPostReaction('u1', p.id, 'love');
    assert.deepEqual(result, { my_reaction: 'love', like_count: 1, reaction_counts: { love: 1 } });
    assert.equal(await Like.countDocuments({ user_id: 'u1', post_id: p._id }), 1);
    await assertConsistent('post', p._id);
  });

  it('treats the same reaction twice as a no-op', async () => {
    const p = await post();
    await setPostReaction('u1', p.id, 'love');
    const again = await setPostReaction('u1', p.id, 'love');
    assert.deepEqual(again, { my_reaction: 'love', like_count: 1, reaction_counts: { love: 1 } });
    assert.equal(await Like.countDocuments({ post_id: p._id }), 1);
    await assertConsistent('post', p._id);
  });

  it('moves the counts when the reaction type changes', async () => {
    const p = await post();
    await setPostReaction('u1', p.id, 'like');
    const result = await setPostReaction('u1', p.id, 'love');
    assert.deepEqual(result, { my_reaction: 'love', like_count: 1, reaction_counts: { love: 1 } });
    assert.equal((await Like.findOne({ user_id: 'u1' }).lean())?.type, 'love');
    await assertConsistent('post', p._id);
  });

  it('aggregates reactions of different users', async () => {
    const p = await post();
    await setPostReaction('u1', p.id, 'like');
    const result = await setPostReaction('u2', p.id, 'love');
    assert.deepEqual(result, {
      my_reaction: 'love',
      like_count: 2,
      reaction_counts: { like: 1, love: 1 },
    });
    await assertConsistent('post', p._id);
  });

  it('removes a reaction and decrements both counters', async () => {
    const p = await post();
    await setPostReaction('u1', p.id, 'love');
    await setPostReaction('u2', p.id, 'like');
    const result = await removePostReaction('u1', p.id);
    assert.deepEqual(result, { my_reaction: null, like_count: 1, reaction_counts: { like: 1 } });
    assert.equal(await Like.countDocuments({ user_id: 'u1' }), 0);
    await assertConsistent('post', p._id);
  });

  it('answers 200 with unchanged counters when removing a reaction that does not exist', async () => {
    const p = await post();
    await setPostReaction('u2', p.id, 'like');
    const result = await removePostReaction('u1', p.id);
    assert.deepEqual(result, { my_reaction: null, like_count: 1, reaction_counts: { like: 1 } });
    await assertConsistent('post', p._id);
  });

  it('sets, changes and removes comment reactions', async () => {
    const p = await post();
    const c = await comment(p._id);
    assert.deepEqual(await setCommentReaction('u1', c.id, 'celebrate'), {
      my_reaction: 'celebrate', like_count: 1, reaction_counts: { celebrate: 1 },
    });
    assert.deepEqual(await setCommentReaction('u1', c.id, 'funny'), {
      my_reaction: 'funny', like_count: 1, reaction_counts: { funny: 1 },
    });
    await assertConsistent('comment', c._id);
    assert.deepEqual(await removeCommentReaction('u1', c.id), {
      my_reaction: null, like_count: 0, reaction_counts: {},
    });
    await assertConsistent('comment', c._id);
    assert.equal((await Post.findById(p._id))?.like_count, 0);
  });

  it('answers 404 for missing, tombstoned and soft-deleted targets without creating anything', async () => {
    const dead = await post({ deleted_at: new Date() });
    const p = await post();
    const softDeleted = await comment(p._id, { is_deleted: true, content: '' });
    const onDead = await comment(dead._id);
    const missing = new Types.ObjectId().toString();

    for (const id of [dead.id, missing]) {
      await appError(setPostReaction('u1', id, 'like'), 404, 'Post not found');
      await appError(removePostReaction('u1', id), 404, 'Post not found');
    }
    for (const id of [softDeleted.id, onDead.id, missing]) {
      await appError(setCommentReaction('u1', id, 'like'), 404, 'Comment not found');
      await appError(removeCommentReaction('u1', id), 404, 'Comment not found');
    }
    assert.equal(await Like.countDocuments({}), 0);
    assert.equal((await Post.findById(dead._id))?.like_count, 0);
  });

  it('keeps counters equal to the Like documents under concurrent mixed operations', async () => {
    const p = await post();
    const c = await comment(p._id);
    let seed = 12345;
    const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    const users = Array.from({ length: 8 }, (_, i) => `fuzz${i}`);

    await Promise.all(
      users.map(async (user) => {
        for (let step = 0; step < 8; step++) {
          const type = REACTION_TYPES[Math.floor(random() * REACTION_TYPES.length)];
          if (random() < 0.25) {
            await removePostReaction(user, p.id);
            await removeCommentReaction(user, c.id);
          } else {
            await setPostReaction(user, p.id, type);
            await setCommentReaction(user, c.id, type);
          }
        }
      }),
    );

    await assertConsistent('post', p._id);
    await assertConsistent('comment', c._id);
  });

  it('keeps one Like and consistent counters when one user reacts concurrently', async () => {
    const p = await post();
    for (let round = 0; round < 5; round++) {
      const user = `race${round}`;
      const results = await Promise.allSettled(
        REACTION_TYPES.map((type) => setPostReaction(user, p.id, type)),
      );
      assert.ok(results.some((r) => r.status === 'fulfilled'));
      for (const r of results) {
        if (r.status === 'rejected') {
          const reason: any = r.reason;
          assert.ok(
            isMongoDuplicateKeyError(reason) ||
              reason?.errorLabels?.includes?.('TransientTransactionError') ||
              reason?.hasErrorLabel?.('TransientTransactionError'),
            String(reason),
          );
        }
      }
      assert.equal(await Like.countDocuments({ user_id: user, post_id: p._id }), 1);
      await assertConsistent('post', p._id);
    }
  });

    it('keeps counters equal to the Like documents when one user mixes PUT and DELETE concurrently', async () => {
    const p = await post();
    const c = await comment(p._id);
    const acceptable = (reason: any) =>
      isMongoDuplicateKeyError(reason) ||
      reason?.errorLabels?.includes?.('TransientTransactionError') ||
      reason?.hasErrorLabel?.('TransientTransactionError');

    for (let round = 0; round < 10; round++) {
      const user = `same${round}`;
      const results = await Promise.allSettled([
        setPostReaction(user, p.id, 'love'),
        setPostReaction(user, p.id, 'funny'),
        removePostReaction(user, p.id),
        setPostReaction(user, p.id, 'like'),
        removePostReaction(user, p.id),
        setPostReaction(user, p.id, 'celebrate'),
        setCommentReaction(user, c.id, 'love'),
        setCommentReaction(user, c.id, 'funny'),
        removeCommentReaction(user, c.id),
        setCommentReaction(user, c.id, 'support'),
      ]);
      for (const r of results) {
        if (r.status === 'rejected') assert.ok(acceptable(r.reason), String(r.reason));
      }
      assert.ok((await Like.countDocuments({ user_id: user, post_id: p._id })) <= 1);
      assert.ok((await Like.countDocuments({ user_id: user, comment_id: c._id })) <= 1);
    }
    await assertConsistent('post', p._id);
    await assertConsistent('comment', c._id);
  });

}

function defineStandaloneFailureScenarios() {
  afterEach(() => mock.restoreAll());

  it('removes a first reaction again when the counter update fails', async () => {
    const p = await post();
    const failure = new Error('counter update failed');
    mock.method(Post as any, 'findOneAndUpdate', failingQuery(failure));
    await assert.rejects(setPostReaction('u1', p.id, 'love'), (e) => e === failure);
    mock.restoreAll();
    assert.equal(await Like.countDocuments({}), 0);
    await assertConsistent('post', p._id);
  });

  it('restores the previous type when a type change fails to update the counters', async () => {
    const p = await post();
    await setPostReaction('u1', p.id, 'like');
    const failure = new Error('counter update failed');
    mock.method(Post as any, 'findOneAndUpdate', failingQuery(failure));
    await assert.rejects(setPostReaction('u1', p.id, 'love'), (e) => e === failure);
    mock.restoreAll();
    assert.equal((await Like.findOne({ user_id: 'u1' }).lean())?.type, 'like');
    await assertConsistent('post', p._id);
  });

  it('restores a removed reaction when the counter update fails', async () => {
    const p = await post();
    await setPostReaction('u1', p.id, 'love');
    const failure = new Error('counter update failed');
    mock.method(Post as any, 'findOneAndUpdate', failingQuery(failure));
    await assert.rejects(removePostReaction('u1', p.id), (e) => e === failure);
    mock.restoreAll();
    assert.equal((await Like.findOne({ user_id: 'u1' }).lean())?.type, 'love');
    await assertConsistent('post', p._id);
  });

  it('restores a removed comment reaction when the comment counter update fails', async () => {
    const p = await post();
    const c = await comment(p._id);
    await setCommentReaction('u1', c.id, 'support');
    const failure = new Error('comment counter update failed');
    mock.method(Comment as any, 'findOneAndUpdate', failingQuery(failure));
    await assert.rejects(removeCommentReaction('u1', c.id), (e) => e === failure);
    mock.restoreAll();
    assert.equal((await Like.findOne({ user_id: 'u1' }).lean())?.type, 'support');
    await assertConsistent('comment', c._id);
  });

  it('keeps a newer PUT when the first same-user PUT later fails its counter update', async () => {
    const p = await post();
    const gate = holdAndFailFirstCounterUpdate(Post);
    const first = setPostReaction('same-put', p.id, 'love');
    await gate.started;

    await setPostReaction('same-put', p.id, 'funny');
    gate.release();
    await assert.rejects(first, (error) => error === gate.failure);

    assert.equal((await Like.findOne({ user_id: 'same-put', post_id: p._id }).lean())?.type, 'funny');
    await assertConsistent('post', p._id);
  });

  it('keeps PUT then DELETE consistent when the PUT counter update fails late', async () => {
    const p = await post();
    const gate = holdAndFailFirstCounterUpdate(Post);
    const put = setPostReaction('put-delete', p.id, 'love');
    await gate.started;

    await removePostReaction('put-delete', p.id);
    gate.release();
    await assert.rejects(put, (error) => error === gate.failure);

    assert.equal(await Like.countDocuments({ user_id: 'put-delete', post_id: p._id }), 0);
    await assertConsistent('post', p._id);
  });

  it('restores a legacy post unlike when its standalone counter update fails', async () => {
    const p = await post();
    await setPostReaction('legacy-post', p.id, 'celebrate');
    const failure = new Error('post counter update failed');
    mock.method(Post as any, 'findOneAndUpdate', failingQuery(failure));

    await assert.rejects(unlikePost('legacy-post', p.id), (error) => error === failure);
    mock.restoreAll();
    assert.equal((await Like.findOne({ user_id: 'legacy-post', post_id: p._id }).lean())?.type, 'celebrate');
    await assertConsistent('post', p._id);
  });

  it('restores a legacy comment unlike when its standalone counter update fails', async () => {
    const p = await post();
    const c = await comment(p._id);
    await setCommentReaction('legacy-comment', c.id, 'support');
    const failure = new Error('comment counter update failed');
    mock.method(Comment as any, 'findByIdAndUpdate', failingQuery(failure));

    await assert.rejects(unlikeComment('legacy-comment', c.id), (error) => error === failure);
    mock.restoreAll();
    assert.equal((await Like.findOne({ user_id: 'legacy-comment', comment_id: c._id }).lean())?.type, 'support');
    await assertConsistent('comment', c._id);
  });

  it('commutes a delayed Phase 3 PUT with legacy comment unlike', async () => {
    const p = await post();
    const c = await comment(p._id);
    const gate = holdAndFailFirstCounterUpdate(Comment);
    const first = setCommentReaction('mixed-comment', c.id, 'love');
    await gate.started;

    await setCommentReaction('mixed-comment', c.id, 'funny');
    await unlikeComment('mixed-comment', c.id);
    gate.release();
    await assert.rejects(first, (error) => error === gate.failure);

    assert.equal(await Like.countDocuments({ user_id: 'mixed-comment', comment_id: c._id }), 0);
    await assertConsistent('comment', c._id);
  });

  it('keeps mixed Phase 3 and legacy comment counters correct in every counter-update order', async () => {
    const orders = [
      [0, 1, 2], [0, 2, 1], [1, 0, 2],
      [1, 2, 0], [2, 0, 1], [2, 1, 0],
    ];

    for (const [round, order] of orders.entries()) {
      const p = await post();
      const c = await comment(p._id);
      const target = { kind: 'comment' as const, id: c._id };
      const counterWrites = [
        () => applyCounterDeltas({
          target,
          deltas: { total: 1, byType: { love: 1 } },
          requireActive: true,
        }),
        () => applyCounterDeltas({
          target,
          deltas: { total: 0, byType: { love: -1, funny: 1 } },
          requireActive: true,
        }),
        () => Comment.findByIdAndUpdate(c.id, {
          $inc: { like_count: -1, 'reaction_counts.funny': -1 },
        }),
      ];

      for (const operationIndex of order!) {
        await counterWrites[operationIndex]!();
      }

      assert.equal(await Like.countDocuments({ user_id: `mixed-order-${round}`, comment_id: c._id }), 0);
      await assertConsistent('comment', c._id);
      mock.restoreAll();
    }
  });

  it('keeps the original error and logs when the compensation also fails', async () => {
    const p = await post();
    await setPostReaction('u1', p.id, 'love');
    const failure = new Error('counter update failed');
    const compensationFailure = new Error('restore failed');
    const logged: unknown[][] = [];
    mock.method(Post as any, 'findOneAndUpdate', failingQuery(failure));
    mock.method(Like as any, 'updateOne', () => ({ exec: async () => { throw compensationFailure; } }) as any);
    mock.method(console, 'error', (...args: unknown[]) => { logged.push(args); });

    await assert.rejects(removePostReaction('u1', p.id), (e) => e === failure);
    assert.equal(logged.length, 1);
    assert.equal(logged[0][0], '[Reaction] Compensation failed');
    assert.equal((logged[0][1] as any).step, 'restoreDeletedReaction');
    assert.equal((logged[0][1] as any).error, compensationFailure);
  });

    it('does not delete a legacy Like that a concurrent PUT already changed when the counter write fails', async () => {
    const p = await post();
    const failure = new Error('counter update failed');
    mock.method(Post as any, 'findOneAndUpdate', () => ({
      select() { return this; },
      session() { return this; },
      lean() { return this; },
      then(_resolve: unknown, reject: (error: unknown) => void) {
        // A concurrent PUT lands between the legacy insert and its counter write.
        Like.updateOne({ user_id: 'u1', post_id: p._id }, { $set: { type: 'love' } }).then(
          () => reject(failure),
          reject,
        );
      },
    }) as any);

    await assert.rejects(likePost('u1', p.id, { forceFallback: true }), (e) => e === failure);
    mock.restoreAll();
    assert.equal((await Like.findOne({ user_id: 'u1' }).lean())?.type, 'love');
  });
}

function defineTransactionFailureScenarios() {
  afterEach(() => mock.restoreAll());

  it('rolls back a first reaction when the counter update fails', async () => {
    const p = await post();
    const failure = new Error('counter update failed');
    mock.method(Post as any, 'findOneAndUpdate', failingQuery(failure));
    await assert.rejects(setPostReaction('u1', p.id, 'love'), (e) => e === failure);
    mock.restoreAll();
    assert.equal(await Like.countDocuments({}), 0);
    await assertConsistent('post', p._id);
  });

  it('rolls back a type change when the counter update fails', async () => {
    const p = await post();
    await setPostReaction('u1', p.id, 'like');
    const failure = new Error('counter update failed');
    mock.method(Post as any, 'findOneAndUpdate', failingQuery(failure));
    await assert.rejects(setPostReaction('u1', p.id, 'love'), (e) => e === failure);
    mock.restoreAll();
    assert.equal((await Like.findOne({ user_id: 'u1' }).lean())?.type, 'like');
    await assertConsistent('post', p._id);
  });

  it('rolls back a removal when the counter update fails', async () => {
    const p = await post();
    await setPostReaction('u1', p.id, 'love');
    const failure = new Error('counter update failed');
    mock.method(Post as any, 'findOneAndUpdate', failingQuery(failure));
    await assert.rejects(removePostReaction('u1', p.id), (e) => e === failure);
    mock.restoreAll();
    assert.equal((await Like.findOne({ user_id: 'u1' }).lean())?.type, 'love');
    await assertConsistent('post', p._id);
  });

  it('rolls back a legacy post unlike when the counter update fails', async () => {
    const p = await post();
    await setPostReaction('tx-legacy-post', p.id, 'celebrate');
    const failure = new Error('post counter update failed');
    mock.method(Post as any, 'findOneAndUpdate', failingQuery(failure));

    await assert.rejects(unlikePost('tx-legacy-post', p.id), (error) => error === failure);
    mock.restoreAll();
    assert.equal((await Like.findOne({ user_id: 'tx-legacy-post', post_id: p._id }).lean())?.type, 'celebrate');
    await assertConsistent('post', p._id);
  });

  it('rolls back a legacy comment unlike when the counter update fails', async () => {
    const p = await post();
    const c = await comment(p._id);
    await setCommentReaction('tx-legacy-comment', c.id, 'support');
    const failure = new Error('comment counter update failed');
    mock.method(Comment as any, 'findByIdAndUpdate', failingQuery(failure));

    await assert.rejects(unlikeComment('tx-legacy-comment', c.id), (error) => error === failure);
    mock.restoreAll();
    assert.equal((await Like.findOne({ user_id: 'tx-legacy-comment', comment_id: c._id }).lean())?.type, 'support');
    await assertConsistent('comment', c._id);
  });
}

describe('feed reaction service with MongoDB standalone fallback', () => {
  let server: MongoMemoryServer;
  before(async () => {
    server = await MongoMemoryServer.create({ binary, instance: { ip: '127.0.0.1' } });
    await mongoose.connect(server.getUri(), { dbName: 'unilink-feed-reaction-service-standalone' });
    await Promise.all([Like.init(), Post.init(), Comment.init()]);
  });
  beforeEach(async () => {
    await Promise.all([Like.deleteMany({}), Post.deleteMany({}), Comment.deleteMany({})]);
  });
  after(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });
  defineScenarios();
  defineStandaloneFailureScenarios();
});

describe('feed reaction service with MongoDB transactions', () => {
  let server: MongoMemoryReplSet;
  before(async () => {
    server = await MongoMemoryReplSet.create({ binary, replSet: { count: 1 } });
    await mongoose.connect(server.getUri(), { dbName: 'unilink-feed-reaction-service-replset' });
    await Promise.all([Like.init(), Post.init(), Comment.init()]);
    assert.equal(isTransactionSupported(), true);
  });
  beforeEach(async () => {
    await Promise.all([Like.deleteMany({}), Post.deleteMany({}), Comment.deleteMany({})]);
  });
  after(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });
  defineScenarios();
  defineTransactionFailureScenarios();
});
