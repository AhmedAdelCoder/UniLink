import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import prisma from '../src/config/postgres.js';
import app from '../src/app.js';
import Comment from '../src/modules/feed/models/Comment.js';
import Like from '../src/modules/feed/models/Like.js';
import Post from '../src/modules/feed/models/Post.js';
import { generateAccessToken } from '../src/utils/jwt.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const knownUsers = new Set([A, B]);
const FORBIDDEN_KEYS = new Set(['_id', '__v', 'author_id', 'user_id', 'password', 'email']);

describe('feed reaction HTTP API at /api/v1/feed', () => {
  let mongo: MongoMemoryServer;
  let http: Server;
  let origin: string;
  const originalFindUnique = prisma.user.findUnique;
  const seen: unknown[] = [];

  before(async () => {
    mongo = await MongoMemoryServer.create({
      binary: { downloadDir: join(process.cwd(), '.cache', 'mongodb-binaries') },
      instance: { ip: '127.0.0.1' },
    });
    await mongoose.connect(mongo.getUri(), { dbName: 'unilink-feed-reaction-http-tests' });
    await Promise.all([Like.init(), Post.init(), Comment.init()]);
    (prisma.user as any).findUnique = async (args: any) => {
      const id = args.where.id;
      return knownUsers.has(id) ? { id, deletedAt: null, role: 'student' } : null;
    };
    http = createServer(app);
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    assert.ok(address && typeof address !== 'string');
    origin = `http://127.0.0.1:${address.port}`;
  });
  beforeEach(async () => {
    seen.length = 0;
    await Promise.all([Like.deleteMany({}), Post.deleteMany({}), Comment.deleteMany({})]);
  });
  afterEach(() => {
    const visit = (value: unknown, path: string) => {
      if (Array.isArray(value)) value.forEach((item, i) => visit(item, `${path}[${i}]`));
      else if (typeof value === 'object' && value !== null) {
        for (const [key, child] of Object.entries(value)) {
          assert.equal(FORBIDDEN_KEYS.has(key), false, `forbidden response key ${path}.${key}`);
          visit(child, `${path}.${key}`);
        }
      }
    };
    seen.forEach((body, i) => visit(body, `response[${i}]`));
  });
  after(async () => {
    (prisma.user as any).findUnique = originalFindUnique;
    await new Promise<void>((resolve, reject) => http.close((e) => (e ? reject(e) : resolve())));
    await mongoose.disconnect();
    await mongo?.stop();
  });

  async function call(
    path: string,
    options: { method?: string; user?: string; auth?: string | null; body?: unknown } = {},
  ) {
    const headers: Record<string, string> = {};
    if (options.auth !== null) {
      headers.authorization =
        options.auth ?? `Bearer ${generateAccessToken({ userId: options.user ?? A, role: 'student' as any })}`;
    }
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${origin}/api/v1/feed${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(5_000),
    });
    const body: any = await response.json();
    seen.push(body);
    return { status: response.status, body };
  }

  const post = (extra: Record<string, unknown> = {}) =>
    Post.create({ author_id: 'author', content: 'post', ...extra });
    const comment = (postId: mongoose.Types.ObjectId, extra: Record<string, unknown> = {}) =>
    Comment.create({ post_id: postId, author_id: 'author', content: 'comment', ...extra });
  const ok = (data: unknown) => ({ success: true, data });

  it('returns the middleware 401 body for all reaction endpoints', async () => {
    const p = await post();
    const c = await comment(p._id);
    for (const [method, path, body] of [
      ['PUT', `/${p.id}/reaction`, { type: 'like' }],
      ['DELETE', `/${p.id}/reaction`, undefined],
      ['PUT', `/comments/${c.id}/reaction`, { type: 'like' }],
      ['DELETE', `/comments/${c.id}/reaction`, undefined],
    ] as const) {
      const r = await call(path, { method, auth: null, body });
      assert.equal(r.status, 401, `${method} ${path}`);
      assert.deepEqual(r.body, { success: false, message: 'Unauthorized' });
    }
    assert.equal(await Like.countDocuments({}), 0);
  });

  it('sets, repeats, changes and removes a post reaction', async () => {
    const p = await post();
    let r = await call(`/${p.id}/reaction`, { method: 'PUT', body: { type: 'love' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, ok({ my_reaction: 'love', like_count: 1, reaction_counts: { love: 1 } }));

    r = await call(`/${p.id}/reaction`, { method: 'PUT', body: { type: 'love' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, ok({ my_reaction: 'love', like_count: 1, reaction_counts: { love: 1 } }));

    r = await call(`/${p.id}/reaction`, { method: 'PUT', body: { type: 'funny' } });
    assert.deepEqual(r.body, ok({ my_reaction: 'funny', like_count: 1, reaction_counts: { funny: 1 } }));

    r = await call(`/${p.id}/reaction`, { method: 'PUT', user: B, body: { type: 'like' } });
    assert.deepEqual(r.body, ok({ my_reaction: 'like', like_count: 2, reaction_counts: { like: 1, funny: 1 } }));

    r = await call(`/${p.id}/reaction`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, ok({ my_reaction: null, like_count: 1, reaction_counts: { like: 1 } }));

    r = await call(`/${p.id}/reaction`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, ok({ my_reaction: null, like_count: 1, reaction_counts: { like: 1 } }));

    assert.equal(await Like.countDocuments({ post_id: p._id }), 1);
    assert.equal((await Post.findById(p._id).lean())?.like_count, 1);
  });

  it('sets, changes and removes a comment reaction without touching the post', async () => {
    const p = await post();
    const c = await comment(p._id);
    let r = await call(`/comments/${c.id}/reaction`, { method: 'PUT', body: { type: 'celebrate' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, ok({ my_reaction: 'celebrate', like_count: 1, reaction_counts: { celebrate: 1 } }));

    r = await call(`/comments/${c.id}/reaction`, { method: 'PUT', body: { type: 'support' } });
    assert.deepEqual(r.body, ok({ my_reaction: 'support', like_count: 1, reaction_counts: { support: 1 } }));

    r = await call(`/comments/${c.id}/reaction`, { method: 'DELETE' });
    assert.deepEqual(r.body, ok({ my_reaction: null, like_count: 0, reaction_counts: {} }));

    assert.equal((await Post.findById(p._id).lean())?.like_count, 0);
    assert.equal(await Like.countDocuments({}), 0);
  });

  it('validates ids and bodies before touching anything', async () => {
    const p = await post();
    const c = await comment(p._id);
    const invalid = [
      await call(`/${p.id}/reaction`, { method: 'PUT', body: { type: 'nope' } }),
      await call(`/${p.id}/reaction`, { method: 'PUT', body: {} }),
      await call(`/${p.id}/reaction`, { method: 'PUT' }),
      await call(`/not-an-id/reaction`, { method: 'PUT', body: { type: 'like' } }),
      await call(`/not-an-id/reaction`, { method: 'DELETE' }),
      await call(`/comments/not-an-id/reaction`, { method: 'PUT', body: { type: 'like' } }),
      await call(`/comments/not-an-id/reaction`, { method: 'DELETE' }),
      await call(`/comments/${c.id}/reaction`, { method: 'PUT', body: { type: 'LIKE' } }),
    ];
    for (const r of invalid) {
      assert.equal(r.status, 400);
      assert.equal(r.body.success, false);
      assert.equal(r.body.message, 'Validation error');
      assert.ok(Array.isArray(r.body.errors));
    }
    assert.equal(await Like.countDocuments({}), 0);
  });

  it('answers 404 for missing, tombstoned and soft-deleted targets', async () => {
    const dead = await post({ deleted_at: new Date() });
    const p = await post();
    const gone = await comment(p._id, { is_deleted: true, content: '' });
    const onDead = await comment(dead._id);
    const missing = new mongoose.Types.ObjectId().toString();

    for (const id of [dead.id, missing]) {
      for (const method of ['PUT', 'DELETE']) {
        const r = await call(`/${id}/reaction`, { method, body: method === 'PUT' ? { type: 'like' } : undefined });
        assert.equal(r.status, 404);
        assert.deepEqual(r.body, { success: false, message: 'Post not found' });
      }
    }
    for (const id of [gone.id, onDead.id, missing]) {
      for (const method of ['PUT', 'DELETE']) {
        const r = await call(`/comments/${id}/reaction`, { method, body: method === 'PUT' ? { type: 'like' } : undefined });
        assert.equal(r.status, 404);
        assert.deepEqual(r.body, { success: false, message: 'Comment not found' });
      }
    }
    assert.equal(await Like.countDocuments({}), 0);
  });

  it('keeps the legacy like endpoints consistent with the reaction counters', async () => {
    const p = await post();
    let r = await call(`/${p.id}/like`, { method: 'POST' });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body, ok({ liked: true, like_count: 1 }));
    let stored: any = await Post.findById(p._id).lean();
    assert.equal(stored.like_count, 1);
    assert.equal(stored.reaction_counts.like, 1);

    r = await call(`/${p.id}/like`, { method: 'POST' });
    assert.equal(r.status, 409);
    assert.deepEqual(r.body, { success: false, message: 'Post already liked' });

    r = await call(`/${p.id}/reaction`, { method: 'PUT', body: { type: 'love' } });
    assert.deepEqual(r.body, ok({ my_reaction: 'love', like_count: 1, reaction_counts: { love: 1 } }));

    // The legacy DELETE removes whatever reaction the user has and fixes that type's counter.
    r = await call(`/${p.id}/like`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, ok({ liked: false, like_count: 0 }));
    stored = await Post.findById(p._id).lean();
    assert.equal(stored.like_count, 0);
    assert.equal(stored.reaction_counts.love ?? 0, 0);
    assert.equal(stored.reaction_counts.like ?? 0, 0);

    r = await call(`/${p.id}/like`, { method: 'DELETE' });
    assert.equal(r.status, 404);
    assert.deepEqual(r.body, { success: false, message: 'Post not liked' });

    const c = await comment(p._id);
    r = await call(`/comments/${c.id}/like`, { method: 'POST' });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body, ok({ liked: true, like_count: 1 }));
    let storedComment: any = await Comment.findById(c._id).lean();
    assert.equal(storedComment.reaction_counts.like, 1);

    r = await call(`/comments/${c.id}/reaction`, { method: 'PUT', body: { type: 'funny' } });
    assert.deepEqual(r.body, ok({ my_reaction: 'funny', like_count: 1, reaction_counts: { funny: 1 } }));

    r = await call(`/comments/${c.id}/like`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, ok({ liked: false, like_count: 0 }));
    storedComment = await Comment.findById(c._id).lean();
    assert.equal(storedComment.like_count, 0);
    assert.equal(storedComment.reaction_counts.funny ?? 0, 0);
    assert.equal(storedComment.reaction_counts.like ?? 0, 0);
  });

  it('refuses the legacy comment like for soft-deleted comments and comments on deleted posts', async () => {
    const dead = await post({ deleted_at: new Date() });
    const p = await post();
    const gone = await comment(p._id, { is_deleted: true, content: '' });
    const onDead = await comment(dead._id);
    for (const id of [gone.id, onDead.id]) {
      const r = await call(`/comments/${id}/like`, { method: 'POST' });
      assert.equal(r.status, 404);
      assert.deepEqual(r.body, { success: false, message: 'Comment not found' });
    }
    assert.equal(await Like.countDocuments({}), 0);
  });
});