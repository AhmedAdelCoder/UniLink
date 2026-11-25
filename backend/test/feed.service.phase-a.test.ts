import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Types } from 'mongoose';
import { MockDatabaseFixture } from './fixtures/mockDb.js';
import { createPost, deletePost, getFeed } from '../src/modules/feed/feed.service.js';
import type { ReactionType } from '../src/modules/feed/reaction.constants.js';

describe('Feed service Phase A mapper integration', () => {
  const db = new MockDatabaseFixture();
  const authorId = 'phase-a-author';
  const viewerId = 'phase-a-viewer';

  before(() => db.install());
  after(() => db.restore());
  beforeEach(() => {
    db.reset();
    db.users.set(authorId, { id: authorId, fullName: 'Author', photoUrl: null });
  });

  const seedPost = (fields: Record<string, unknown> = {}) => {
    const id = new Types.ObjectId();
    const now = new Date('2025-01-01T00:00:00Z');
    db.posts.set(String(id), {
      _id: id,
      author_id: authorId,
      content: 'Post body',
      image_url: null,
      skills_tags: [],
      like_count: 0,
      comment_count: 0,
      deleted_at: null,
      created_at: now,
      updated_at: now,
      ...fields,
    } as any);
    return id;
  };

  const seedLike = (postId: Types.ObjectId, type?: ReactionType) => {
    db.likes.set(new Types.ObjectId().toString(), {
      _id: new Types.ObjectId(),
      user_id: viewerId,
      post_id: postId,
      comment_id: null,
      created_at: new Date(),
      ...(type ? { type } : {}),
    } as any);
  };

  it('maps the viewer reaction and leaves unmatched posts unreacted', async () => {
    const reacted = seedPost();
    seedPost();
    seedLike(reacted, 'love');
    const { items } = await getFeed(viewerId, 10);
    const dto = items.find((item) => item.id === String(reacted))!;
    assert.equal(dto?.my_reaction, 'love');
    assert.equal(dto?.liked_by_me, true);
    const other = items.find((item) => item.id !== String(reacted))!;
    assert.equal(other?.my_reaction, null);
    assert.equal(other?.liked_by_me, false);
  });

  it('defaults a legacy like without a type to like', async () => {
    const postId = seedPost();
    seedLike(postId);
    const { items } = await getFeed(viewerId, 10);
    assert.equal(items[0]?.my_reaction, 'like');
  });

  it('maps legacy image_url and does not expose private post fields', async () => {
    const postId = seedPost({
      image_url: 'https://example.test/legacy.png',
      edited_at: new Date(),
      cleanup_state: { status: 'pending' },
    });
    const { items } = await getFeed(viewerId, 10);
    const dto = items.find((item) => item.id === String(postId))!;
    assert.deepEqual(dto.image_urls, ['https://example.test/legacy.png']);
    for (const key of ['author_id', 'deleted_at', 'cleanup_state', 'edited_at']) {
      assert.equal(key in dto, false);
    }
  });

  it('creates mapped posts with string ids, images, defaults, and no reaction', async () => {
    const withImage = await createPost(authorId, {
      content: 'with image', image_url: 'https://example.test/post.png', skills_tags: [],
    });
    const withoutImage = await createPost(authorId, {
      content: 'without image', skills_tags: [],
    });

    assert.equal(typeof withImage.id, 'string');
    assert.deepEqual(withImage.image_urls, ['https://example.test/post.png']);
    assert.deepEqual(withoutImage.image_urls, []);
    for (const dto of [withImage, withoutImage]) {
      assert.equal(dto.my_reaction, null);
      assert.equal(dto.liked_by_me, false);
      assert.equal(dto.share_count, 0);
      assert.equal(dto.is_edited, false);
    }
  });

  it('returns a string id when deleting a post', async () => {
    const post = await createPost(authorId, { content: 'delete me', skills_tags: [] });
    const result = await deletePost(authorId, post.id);

    assert.deepEqual(result, { id: String(post.id), deleted: true });
    assert.equal(typeof result.id, 'string');
  });
});
