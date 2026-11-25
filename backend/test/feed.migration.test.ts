import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { join } from 'node:path';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import Like from '../src/modules/feed/models/Like.js';
import Post from '../src/modules/feed/models/Post.js';
import Comment from '../src/modules/feed/models/Comment.js';
import { migrate } from '../scripts/migrate-feed-v2.js';

describe('feed v2 migration with real MongoDB', () => {
  let server: MongoMemoryServer;
  before(async () => {
    server = await MongoMemoryServer.create({ binary: { downloadDir: join(process.cwd(), '.cache', 'mongodb-binaries') }, instance: { ip: '127.0.0.1' } });
    await mongoose.connect(server.getUri(), { dbName: 'unilink-feed-migration-tests' });
    await Promise.all([Like.init(), Post.init(), Comment.init()]);
  });
  beforeEach(async () => { await Promise.all([Like.deleteMany({}), Post.deleteMany({}), Comment.deleteMany({})]); });
  after(async () => { await mongoose.disconnect(); await server?.stop(); });

  it('migrates legacy documents, preserves timestamps and is idempotent', async () => {
    const postId = new Types.ObjectId();
    const imagePostId = new Types.ObjectId();
    const noImagePostId = new Types.ObjectId();
    const rootId = new Types.ObjectId();
    const reply1Id = new Types.ObjectId();
    const reply2Id = new Types.ObjectId();
    const postUpdated = new Date('2020-01-01T00:00:00Z');
    const commentUpdated = new Date('2020-02-01T00:00:00Z');
    await Like.collection.insertMany([{ _id: new Types.ObjectId(), user_id: 'u', post_id: postId, created_at: new Date() }]);
    await Post.collection.insertMany([
      { _id: imagePostId, author_id: 'a', content: 'image', image_url: 'image.png', like_count: 7, comment_count: 0, created_at: new Date(), updated_at: postUpdated },
      { _id: noImagePostId, author_id: 'a', content: 'no image', like_count: 0, comment_count: 0, created_at: new Date(), updated_at: postUpdated },
    ]);
    await Comment.collection.insertMany([
      { _id: rootId, post_id: imagePostId, author_id: 'a', parent_comment_id: null, content: 'root', like_count: 3, created_at: new Date(), updated_at: commentUpdated },
      { _id: reply1Id, post_id: imagePostId, author_id: 'b', parent_comment_id: rootId, content: 'reply 1', like_count: 1, created_at: new Date(), updated_at: commentUpdated },
      { _id: reply2Id, post_id: imagePostId, author_id: 'c', parent_comment_id: rootId, content: 'reply 2', like_count: 0, created_at: new Date(), updated_at: commentUpdated },
    ]);

    await migrate();
    const likes = await Like.collection.find({}).toArray();
    assert.equal(likes[0]?.type, 'like');
    const imagePost = await Post.collection.findOne({ _id: imagePostId });
    const noImagePost = await Post.collection.findOne({ _id: noImagePostId });
    assert.deepEqual(imagePost?.reaction_counts, { like: 7, love: 0, celebrate: 0, support: 0, insightful: 0, funny: 0 });
    assert.deepEqual(imagePost?.image_urls, ['image.png']);
    assert.equal(imagePost?.share_count, 0); assert.equal(imagePost?.shared_post_id, null); assert.equal(imagePost?.type, 'post'); assert.equal(imagePost?.job_id, null); assert.equal(imagePost?.edited_at, null);
    assert.deepEqual(noImagePost?.image_urls, []);
    assert.equal(imagePost?.updated_at?.getTime(), postUpdated.getTime());
    assert.equal(noImagePost?.updated_at?.getTime(), postUpdated.getTime());
    const root = await Comment.collection.findOne({ _id: rootId });
    assert.deepEqual(root?.reaction_counts, { like: 3, love: 0, celebrate: 0, support: 0, insightful: 0, funny: 0 });
    assert.equal(root?.is_deleted, false); assert.equal(root?.reply_to_comment_id, null); assert.equal(root?.reply_to_user_id, null); assert.equal(root?.edited_at, null); assert.equal(root?.reply_count, 2);
    for (const id of [rootId, reply1Id, reply2Id]) {
      const migratedComment = await Comment.collection.findOne({ _id: id });
      assert.deepEqual(migratedComment?.reaction_counts, {
        like: id.equals(rootId) ? 3 : id.equals(reply1Id) ? 1 : 0,
        love: 0, celebrate: 0, support: 0, insightful: 0, funny: 0,
      });
      assert.equal(migratedComment?.is_deleted, false);
      assert.equal(migratedComment?.reply_to_comment_id, null);
      assert.equal(migratedComment?.reply_to_user_id, null);
      assert.equal(migratedComment?.edited_at, null);
      assert.equal(migratedComment?.updated_at?.getTime(), commentUpdated.getTime());
    }

    const afterFirst = {
      likes: await Like.collection.find({}).sort({ _id: 1 }).toArray(),
      posts: await Post.collection.find({}).sort({ _id: 1 }).toArray(),
      comments: await Comment.collection.find({}).sort({ _id: 1 }).toArray(),
    };
    await migrate();
    assert.deepEqual({
      likes: await Like.collection.find({}).sort({ _id: 1 }).toArray(),
      posts: await Post.collection.find({}).sort({ _id: 1 }).toArray(),
      comments: await Comment.collection.find({}).sort({ _id: 1 }).toArray(),
    }, afterFirst);
  });

  it('does not overwrite documents that already contain the new fields', async () => {
    const id = new Types.ObjectId();
    const counts = { like: 4, love: 2, celebrate: 1, support: 3, insightful: 5, funny: 6 };
    const updatedAt = new Date('2021-03-04T00:00:00Z');
    await Like.collection.insertOne({ _id: new Types.ObjectId(), user_id: 'u', post_id: id, type: 'love', created_at: new Date() });
    await Post.collection.insertOne({ _id: id, author_id: 'a', content: 'kept', image_url: 'legacy.png', image_urls: ['kept.png'], like_count: 99, reaction_counts: counts, comment_count: 0, share_count: 12, shared_post_id: null, type: 'job', job_id: 'job-1', edited_at: updatedAt, created_at: updatedAt, updated_at: updatedAt });
    await migrate();
    const post = await Post.collection.findOne({ _id: id });
    assert.deepEqual(post?.reaction_counts, counts); assert.deepEqual(post?.image_urls, ['kept.png']);
    assert.equal(post?.share_count, 12); assert.equal(post?.type, 'job'); assert.equal(post?.job_id, 'job-1'); assert.equal(post?.edited_at?.getTime(), updatedAt.getTime());
    assert.equal((await Like.collection.findOne({ user_id: 'u' }))?.type, 'love');
  });
  it('fills missing post and comment fields independently without overwriting existing values', async () => {
    const postWithTypeId = new Types.ObjectId();
    const postWithValuesId = new Types.ObjectId();
    const commentWithDeletedId = new Types.ObjectId();
    const commentWithValuesId = new Types.ObjectId();
    const updatedAt = new Date('2022-04-05T06:07:08Z');
    const commentEditedAt = new Date('2022-05-06T07:08:09Z');

    await Post.collection.insertMany([
      {
        _id: postWithTypeId,
        author_id: 'author-1',
        content: 'post with type',
        like_count: 0,
        comment_count: 0,
        type: 'post',
        created_at: updatedAt,
        updated_at: updatedAt,
      },
      {
        _id: postWithValuesId,
        author_id: 'author-2',
        content: 'post with existing values',
        like_count: 0,
        comment_count: 0,
        share_count: 5,
        job_id: 'j1',
        created_at: updatedAt,
        updated_at: updatedAt,
      },
    ]);
    await Comment.collection.insertMany([
      {
        _id: commentWithDeletedId,
        post_id: postWithTypeId,
        author_id: 'author-1',
        parent_comment_id: null,
        content: 'deleted comment',
        like_count: 0,
        is_deleted: true,
        created_at: updatedAt,
        updated_at: updatedAt,
      },
      {
        _id: commentWithValuesId,
        post_id: postWithTypeId,
        author_id: 'author-2',
        parent_comment_id: null,
        content: 'comment with existing values',
        like_count: 0,
        reply_to_user_id: 'u1',
        edited_at: commentEditedAt,
        created_at: updatedAt,
        updated_at: updatedAt,
      },
    ]);

    const readState = async () => ({
      posts: await Post.collection.find({ _id: { $in: [postWithTypeId, postWithValuesId] } }).sort({ _id: 1 }).toArray(),
      comments: await Comment.collection.find({ _id: { $in: [commentWithDeletedId, commentWithValuesId] } }).sort({ _id: 1 }).toArray(),
    });

    await migrate();
    const firstState = await readState();
    const postWithType = firstState.posts.find((post) => post._id.equals(postWithTypeId));
    const postWithValues = firstState.posts.find((post) => post._id.equals(postWithValuesId));
    const commentWithDeleted = firstState.comments.find((comment) => comment._id.equals(commentWithDeletedId));
    const commentWithValues = firstState.comments.find((comment) => comment._id.equals(commentWithValuesId));

    assert.equal(postWithType?.type, 'post');
    assert.equal(postWithType?.share_count, 0);
    assert.equal(postWithType?.shared_post_id, null);
    assert.equal(postWithType?.job_id, null);
    assert.equal(postWithType?.edited_at, null);
    assert.equal(postWithValues?.type, 'post');
    assert.equal(postWithValues?.share_count, 5);
    assert.equal(postWithValues?.job_id, 'j1');
    assert.equal(postWithValues?.shared_post_id, null);
    assert.equal(postWithValues?.edited_at, null);
    assert.equal(commentWithDeleted?.is_deleted, true);
    assert.equal(commentWithDeleted?.reply_to_comment_id, null);
    assert.equal(commentWithDeleted?.reply_to_user_id, null);
    assert.equal(commentWithDeleted?.edited_at, null);
    assert.equal(commentWithValues?.is_deleted, false);
    assert.equal(commentWithValues?.reply_to_comment_id, null);
    assert.equal(commentWithValues?.reply_to_user_id, 'u1');
    assert.equal(commentWithValues?.edited_at?.getTime(), commentEditedAt.getTime());
    for (const document of [...firstState.posts, ...firstState.comments]) {
      assert.equal(document.updated_at.getTime(), updatedAt.getTime());
    }

    await migrate();
    const secondState = await readState();
    assert.deepEqual(secondState, firstState);
    for (const document of [...secondState.posts, ...secondState.comments]) {
      assert.equal(document.updated_at.getTime(), updatedAt.getTime());
    }
  });
});
