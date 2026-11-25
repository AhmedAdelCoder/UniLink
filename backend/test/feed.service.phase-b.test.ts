import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Types } from 'mongoose';
import { MockDatabaseFixture } from './fixtures/mockDb.js';
import { createPost, getComments, updatePost } from '../src/modules/feed/feed.service.js';
import type { ReactionType } from '../src/modules/feed/reaction.constants.js';

describe('Feed service Phase B mapper integration', () => {
  const db = new MockDatabaseFixture();
  const authorId = 'phase-b-author';
  const viewerId = 'phase-b-viewer';
  const replyAuthorId = 'phase-b-reply-author';

  before(() => db.install());
  after(() => db.restore());
  beforeEach(() => {
    db.reset();
    db.users.set(authorId, { id: authorId, fullName: 'Post Author', photoUrl: 'author.png' });
    db.users.set(viewerId, { id: viewerId, fullName: 'Viewer', photoUrl: null });
    db.users.set(replyAuthorId, { id: replyAuthorId, fullName: 'Reply Author', photoUrl: null });
  });

  const seedPost = (fields: Record<string, unknown> = {}) => {
    const id = new Types.ObjectId();
    const now = new Date('2025-01-01T00:00:00Z');
    db.posts.set(String(id), {
      _id: id,
      author_id: authorId,
      content: 'Original post',
      image_url: 'old.png',
      image_urls: ['old.png'],
      skills_tags: ['old'],
      like_count: 1,
      comment_count: 0,
      deleted_at: null,
      edited_at: null,
      created_at: now,
      updated_at: now,
      ...fields,
    } as any);
    return id;
  };

  const seedComment = (postId: Types.ObjectId, fields: Record<string, unknown> = {}) => {
    const id = new Types.ObjectId();
    db.comments.set(String(id), {
      _id: id,
      post_id: postId,
      author_id: authorId,
      parent_comment_id: null,
      reply_to_comment_id: null,
      reply_to_user_id: null,
      content: 'Comment body',
      like_count: 0,
      reaction_counts: {},
      reply_count: 0,
      is_deleted: false,
      edited_at: null,
      created_at: new Date('2025-01-02T00:00:00Z'),
      updated_at: new Date('2025-01-02T00:00:00Z'),
      ...fields,
    } as any);
    return id;
  };

  const seedCommentLike = (commentId: Types.ObjectId, type?: ReactionType) => {
    const id = new Types.ObjectId();
    db.likes.set(String(id), {
      _id: id,
      user_id: viewerId,
      post_id: null,
      comment_id: commentId,
      created_at: new Date(),
      ...(type ? { type } : {}),
    } as any);
  };

  it('maps updatePost with public author, viewer reaction, edit time, and string id', async () => {
    const postId = seedPost();
    const result = await updatePost(authorId, String(postId), { content: 'Updated post' });
    const storedPost = db.posts.get(String(postId))!;

    assert.equal(typeof result.id, 'string');
    assert.equal(result.id, String(postId));
    assert.equal(result.author?.id, authorId);
    assert.equal(result.author?.fullName, 'Post Author');
    assert.equal(result.my_reaction, null);
    assert.equal(result.liked_by_me, false);
    assert.equal(result.is_edited, true);
    assert.ok(result.updated_at instanceof Date);
    assert.equal(result.updated_at?.getTime(), storedPost.edited_at?.getTime());
    assert.equal('author_id' in result, false);

    const likeId = new Types.ObjectId();
    db.likes.set(String(likeId), {
      _id: likeId,
      user_id: authorId,
      post_id: postId,
      comment_id: null,
      type: 'love',
      created_at: new Date(),
    });
    const reacted = await updatePost(authorId, String(postId), { content: 'Updated again' });
    assert.equal(reacted.my_reaction, 'love');
    assert.equal(reacted.liked_by_me, true);
    assert.equal(reacted.updated_at?.getTime(), storedPost.edited_at?.getTime());

    delete db.likes.get(String(likeId))!.type;
    const legacyReaction = await updatePost(authorId, String(postId), { content: 'Legacy reaction' });
    assert.equal(legacyReaction.my_reaction, 'like');
    db.users.delete(authorId);
    const missingAuthor = await updatePost(authorId, String(postId), { content: 'Missing author row' });
    assert.equal(missingAuthor.author, null);
  });

  it('keeps image_urls synchronized for image updates and leaves them untouched for content-only updates', async () => {
    const postId = seedPost();
    const withImage = await updatePost(authorId, String(postId), { image_url: 'new.png' });
    assert.deepEqual(withImage.image_urls, ['new.png']);

    const cleared = await updatePost(authorId, String(postId), { image_url: null });
    assert.deepEqual(cleared.image_urls, []);

    const currentPostId = seedPost();
    const contentOnly = await updatePost(authorId, String(currentPostId), { content: 'Content only' });
    assert.deepEqual(contentOnly.image_urls, ['old.png']);
  });

  it('preserves updatePost 404 and 403 ownership errors', async () => {
    await assert.rejects(
      updatePost(authorId, new Types.ObjectId().toString(), { content: 'missing' }),
      { name: 'AppError', message: 'Post not found', statusCode: 404 }
    );

    const postId = seedPost();
    await assert.rejects(
      updatePost(viewerId, String(postId), { content: 'not owner' }),
      { name: 'AppError', message: 'You are not allowed to update this post', statusCode: 403 }
    );
  });

  it('maps comment reactions and defaults legacy likes to like', async () => {
    const postId = seedPost();
    const loved = seedComment(postId);
    const legacy = seedComment(postId, { created_at: new Date('2025-01-03T00:00:00Z') });
    seedComment(postId, { created_at: new Date('2025-01-04T00:00:00Z') });
    seedCommentLike(loved, 'love');
    seedCommentLike(legacy);

    const { items } = await getComments(viewerId, String(postId), 10);
    const lovedDto = items.find((item) => item.id === String(loved))!;
    const legacyDto = items.find((item) => item.id === String(legacy))!;
    const unmatched = items.find((item) => item.id !== String(loved) && item.id !== String(legacy))!;
    assert.equal(lovedDto.my_reaction, 'love');
    assert.equal(lovedDto.liked_by_me, true);
    assert.equal(legacyDto.my_reaction, 'like');
    assert.equal(legacyDto.liked_by_me, true);
    assert.equal(unmatched.my_reaction, null);
    assert.equal(unmatched.liked_by_me, false);
  });

  it('uses embedded reply counts, resolves reply names, and emits matching public DTO keys', async () => {
    const postId = seedPost();
    const top = seedComment(postId);
    seedComment(postId, {
      parent_comment_id: top,
      reply_to_comment_id: top,
      reply_to_user_id: replyAuthorId,
      author_id: replyAuthorId,
      created_at: new Date('2025-01-03T00:00:00Z'),
    });
    seedComment(postId, {
      parent_comment_id: top,
      reply_to_comment_id: top,
      created_at: new Date('2025-01-04T00:00:00Z'),
    });

    const { items } = await getComments(viewerId, String(postId), 10);
    const item = items[0]!;
    assert.equal(item.reply_count, 2);
    assert.equal(item.replies.length, 2);
    assert.equal(item.replies[0]?.reply_to_user_name, 'Reply Author');
    assert.equal(item.replies[1]?.reply_to_user_name, null);
    assert.equal(item.replies[0]?.reply_count, 0);
    const topLevelDtoKeys = Object.keys(item).filter((key) => key !== 'replies').sort();
    assert.deepEqual(Object.keys(item.replies[0]!).sort(), topLevelDtoKeys);
    for (const key of ['author_id']) {
      assert.equal(key in item, false);
      assert.equal(key in item.replies[0]!, false);
    }
  });
});
