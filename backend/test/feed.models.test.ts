import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { join } from 'node:path';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { REACTION_TYPES } from '../src/modules/feed/reaction.constants.js';
import Like from '../src/modules/feed/models/Like.js';
import Post from '../src/modules/feed/models/Post.js';
import Comment from '../src/modules/feed/models/Comment.js';

describe('feed models with real MongoDB', () => {
  let server: MongoMemoryServer;
  before(async () => {
    server = await MongoMemoryServer.create({ binary: { downloadDir: join(process.cwd(), '.cache', 'mongodb-binaries') }, instance: { ip: '127.0.0.1' } });
    await mongoose.connect(server.getUri(), { dbName: 'unilink-feed-model-tests' });
    await Promise.all([Like.init(), Post.init(), Comment.init()]);
  });
  beforeEach(async () => { await Promise.all([Like.deleteMany({}), Post.deleteMany({}), Comment.deleteMany({})]); });
  after(async () => { await mongoose.disconnect(); await server?.stop(); });

  it('validates reactions and enforces one target plus per-target uniqueness', async () => {
    const postId = new Types.ObjectId();
    const commentId = new Types.ObjectId();
    assert.equal(new Like({ user_id: 'default', post_id: postId }).type, 'like');
    await assert.rejects(new Like({ user_id: 'bad', post_id: postId, type: 'unknown' }).validate());
    for (const type of REACTION_TYPES) await new Like({ user_id: type, post_id: postId, type }).validate();
    await assert.rejects(new Like({ user_id: 'none' }).validate(), /exactly one/);
    await assert.rejects(new Like({ user_id: 'both', post_id: postId, comment_id: commentId }).validate(), /exactly one/);
    await Like.create({ user_id: 'same-post', post_id: postId });
    await assert.rejects(Like.create({ user_id: 'same-post', post_id: postId }), (e: any) => e.code === 11000);
    await Like.create({ user_id: 'same-comment', comment_id: commentId });
    await assert.rejects(Like.create({ user_id: 'same-comment', comment_id: commentId }), (e: any) => e.code === 11000);
  });

  it('declares the expected reaction listing indexes and no obsolete single post index', async () => {
    const indexes = await Like.collection.indexes();
    const hasIndex = (keys: Record<string, number>, partial: Record<string, unknown>) => indexes.some((idx) =>
      JSON.stringify(idx.key) === JSON.stringify(keys) && JSON.stringify(idx.partialFilterExpression) === JSON.stringify(partial));
    assert.ok(hasIndex({ post_id: 1, created_at: -1, _id: -1 }, { post_id: { $type: 'objectId' } }));
    assert.ok(hasIndex({ post_id: 1, type: 1, created_at: -1, _id: -1 }, { post_id: { $type: 'objectId' } }));
    assert.ok(hasIndex({ comment_id: 1 }, { comment_id: { $type: 'objectId' } }));
    assert.equal(Like.schema.indexes().some(([keys]) => Object.keys(keys).length === 1 && keys.post_id === 1), false);
  });

  it('applies post defaults and validates content, type and nonnegative reaction counts', async () => {
    const post = new Post({ author_id: 'author', content: 'post' });
    assert.deepEqual(post.image_urls, []);
    assert.deepEqual(post.toObject().reaction_counts, { like: 0, love: 0, celebrate: 0, support: 0, insightful: 0, funny: 0 });
    assert.equal(post.share_count, 0); assert.equal(post.shared_post_id, null); assert.equal(post.type, 'post'); assert.equal(post.job_id, null); assert.equal(post.edited_at, null);
    await assert.rejects(new Post({ author_id: 'author', content: '' }).validate());
    await new Post({ author_id: 'author', shared_post_id: new Types.ObjectId() }).validate();
    await assert.rejects(new Post({ author_id: 'author', content: 'x', type: 'other' }).validate());
    await assert.rejects(new Post({ author_id: 'author', content: 'x', reaction_counts: { like: -1 } }).validate());
  });

  it('applies comment defaults and validates deleted content, size and reply index', async () => {
    const postId = new Types.ObjectId();
    const comment = new Comment({ post_id: postId, author_id: 'author', content: 'comment' });
    assert.equal(comment.is_deleted, false); assert.equal(comment.reply_count, 0); assert.equal(comment.edited_at, null);
    assert.equal(comment.reply_to_comment_id, null); assert.equal(comment.reply_to_user_id, null);
    assert.deepEqual(comment.toObject().reaction_counts, { like: 0, love: 0, celebrate: 0, support: 0, insightful: 0, funny: 0 });
    await assert.rejects(new Comment({ post_id: postId, author_id: 'author' }).validate());
    await new Comment({ post_id: postId, author_id: 'author', is_deleted: true, content: '' }).validate();
    await assert.rejects(new Comment({ post_id: postId, author_id: 'author', content: 'x'.repeat(1501) }).validate());
    const indexes = await Comment.collection.indexes();
    assert.ok(indexes.some((idx) => JSON.stringify(idx.key) === JSON.stringify({ parent_comment_id: 1, created_at: 1, _id: 1 })));
  });

  it('rejects negative reaction counts and accepts zero for every reaction type', async () => {
    const postId = new Types.ObjectId();
    for (const type of REACTION_TYPES) {
      await assert.rejects(new Post({
        author_id: 'author',
        content: 'post',
        reaction_counts: { [type]: -1 },
      }).validate(), `Post accepts a negative ${type} count`);
      await new Post({
        author_id: 'author',
        content: 'post',
        reaction_counts: { [type]: 0 },
      }).validate();

      await assert.rejects(new Comment({
        post_id: postId,
        author_id: 'author',
        content: 'comment',
        reaction_counts: { [type]: -1 },
      }).validate(), `Comment accepts a negative ${type} count`);
      await new Comment({
        post_id: postId,
        author_id: 'author',
        content: 'comment',
        reaction_counts: { [type]: 0 },
      }).validate();
    }
  });

});
