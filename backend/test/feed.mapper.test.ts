
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Types } from 'mongoose';
import { REACTION_TYPES } from '../src/modules/feed/reaction.constants.js';
import {
  toCommentDto,
  toPostDto,
  toReactionCounts,
} from '../src/modules/feed/mappers/feed.mapper.js';

describe('feed mapper', () => {
  it('maps only positive reaction counts and tolerates missing input', () => {
    assert.deepEqual(
      toReactionCounts({ like: 2, love: 0, funny: 1 }),
      { like: 2, funny: 1 },
    );

    assert.deepEqual(toReactionCounts(null), {});
    assert.deepEqual(toReactionCounts(undefined), {});
    assert.deepEqual(toReactionCounts({ love: 3 }), { love: 3 });

    assert.deepEqual(
      Object.keys(toReactionCounts({ like: 1, unknown: 9 } as never)),
      ['like'],
    );
  });

  it('preserves all valid reaction types and excludes unknown keys', () => {
    const input = Object.fromEntries(
      REACTION_TYPES.map((type, index) => [type, index + 1]),
    );

    const result = toReactionCounts(input);

    assert.deepEqual(
      Object.keys(result).sort(),
      [...REACTION_TYPES].sort(),
    );

    for (const [index, type] of REACTION_TYPES.entries()) {
      assert.equal(result[type], index + 1);
    }

    assert.deepEqual(
      toReactionCounts({ ...input, unknown: 99 } as never),
      result,
    );
  });

  it('maps posts with legacy and current images, omitting private source fields', () => {
    const id = new Types.ObjectId();
    const editedAt = new Date('2025-01-02T03:04:05Z');

    const source = {
      _id: id,
      content: 'hello',
      image_url: 'legacy.png',
      image_urls: [],
      skills_tags: null,
      like_count: 1,
      reaction_counts: null,
      comment_count: 2,
      share_count: null,
      edited_at: editedAt,
      created_at: new Date('2025-01-01T00:00:00Z'),
      updated_at: new Date('2030-01-01T00:00:00Z'),
      author_id: 'private',
      deleted_at: new Date('2025-01-03T00:00:00Z'),
      cleanup_state: {},
      shared_post_id: new Types.ObjectId(),
      unknown: 'secret',
    } as any;

    const original = JSON.stringify(source);

    const author = {
      id: 'author',
      fullName: 'Author',
      photoUrl: null,
    };

    const dto = toPostDto(source, {
      author,
      myReaction: 'love',
    });

    assert.equal(dto.id, String(id));
    assert.deepEqual(dto.image_urls, ['legacy.png']);
    assert.equal(dto.image_url, 'legacy.png');
    assert.deepEqual(dto.skills_tags, []);
    assert.equal(dto.share_count, 0);
    assert.equal(dto.is_edited, true);
    assert.equal(dto.updated_at, editedAt);
    assert.equal(dto.my_reaction, 'love');
    assert.equal(dto.liked_by_me, true);
    assert.equal(dto.author, author);

    assert.deepEqual(
      Object.keys(dto).sort(),
      [
        'id',
        'content',
        'image_url',
        'image_urls',
        'skills_tags',
        'like_count',
        'comment_count',
        'share_count',
        'reaction_counts',
        'my_reaction',
        'liked_by_me',
        'is_edited',
        'updated_at',
        'created_at',
        'author',
      ].sort(),
    );

    // Verify that the mapper does not mutate the original source.
    assert.equal(JSON.stringify(source), original);

    const multiple = toPostDto(
      {
        ...source,
        image_urls: ['first.png', 'second.png'],
      },
      {
        author: null,
        myReaction: null,
      },
    );

    assert.deepEqual(multiple.image_urls, ['first.png', 'second.png']);
    assert.equal(multiple.image_url, 'first.png');
    assert.equal(multiple.liked_by_me, false);

    const plain = toPostDto(
      {
        ...source,
        image_url: null,
        image_urls: null,
        edited_at: null,
      },
      {
        author: null,
        myReaction: null,
      },
    );

    assert.deepEqual(plain.image_urls, []);
    assert.equal(plain.image_url, null);
    assert.equal(plain.is_edited, false);
    assert.equal(plain.updated_at, null);

    // Post mapper must preserve a null author.
    assert.equal(plain.author, null);
  });

  it('maps comments, deleted content, replies and edit state', () => {
    const id = new Types.ObjectId();
    const postId = new Types.ObjectId();
    const parent = new Types.ObjectId();
    const replyTo = new Types.ObjectId();

    const author = {
      id: 'author',
      fullName: 'Author',
      photoUrl: null,
    };

    const editedAt = new Date('2025-02-03T00:00:00Z');

    const common = {
      _id: id,
      post_id: postId,
      parent_comment_id: null,
      reply_to_comment_id: null,
      content: 'text',
      like_count: 2,
      reaction_counts: { like: 2 },
      created_at: new Date(),
    };

    const deleted = toCommentDto(
      {
        ...common,
        parent_comment_id: parent,
        reply_to_comment_id: replyTo,
        is_deleted: true,
        reply_count: 4,
        edited_at: editedAt,
      },
      {
        author,
        myReaction: null,
        replyToUserName: 'Reply name',
      },
    );

    assert.equal(deleted.id, String(id));
    assert.equal(deleted.post_id, String(postId));
    assert.equal(deleted.parent_comment_id, String(parent));
    assert.equal(deleted.reply_to_comment_id, String(replyTo));
    assert.equal(deleted.content, '');
    assert.equal(deleted.author, null);
    assert.equal(deleted.reply_count, 4);
    assert.equal(deleted.like_count, 2);
    assert.equal(deleted.reply_to_user_name, 'Reply name');
    assert.equal(deleted.is_edited, true);
    assert.equal(deleted.updated_at, editedAt);

    assert.deepEqual(
      Object.keys(deleted).sort(),
      [
        'id',
        'post_id',
        'parent_comment_id',
        'reply_to_comment_id',
        'reply_to_user_name',
        'content',
        'is_deleted',
        'like_count',
        'reaction_counts',
        'my_reaction',
        'liked_by_me',
        'reply_count',
        'is_edited',
        'updated_at',
        'created_at',
        'author',
      ].sort(),
    );

    const alive = toCommentDto(common, {
      author,
      myReaction: null,
      replyToUserName: null,
    });

    assert.equal(alive.content, 'text');
    assert.equal(alive.author, author);
    assert.equal(alive.parent_comment_id, null);
    assert.equal(alive.reply_to_comment_id, null);
    assert.equal(alive.reply_count, 0);
    assert.equal(alive.is_edited, false);
    assert.equal(alive.updated_at, null);

    // A non-deleted comment must also preserve a null author.
    const aliveWithoutAuthor = toCommentDto(common, {
      author: null,
      myReaction: null,
      replyToUserName: null,
    });

    assert.equal(aliveWithoutAuthor.content, 'text');
    assert.equal(aliveWithoutAuthor.author, null);
  });
});
