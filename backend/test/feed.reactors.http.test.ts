import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import prisma from '../src/config/postgres.js';
import app from '../src/app.js';
import Comment from '../src/modules/feed/models/Comment.js';
import Like from '../src/modules/feed/models/Like.js';
import Post from '../src/modules/feed/models/Post.js';
import { generateAccessToken } from '../src/utils/jwt.js';
import type { ReactionType } from '../src/modules/feed/reaction.constants.js';

const VIEWER = '11111111-1111-4111-8111-111111111111';
const FORBIDDEN_KEYS = new Set(['_id', '__v', 'author_id', 'user_id', 'password', 'email']);
const directory = new Map(
  ['u1', 'u2', 'u3', 'u4', 'u5'].map((id, i) => [
    id,
    { id, fullName: `User ${i + 1}`, photoUrl: i === 0 ? 'u1.png' : null, privateField: 'secret' },
  ]),
);

describe('feed reactors HTTP API at /api/v1/feed', () => {
  let mongo: MongoMemoryServer;
  let http: Server;
  let origin: string;
  const originalFindUnique = prisma.user.findUnique;
  const originalFindMany = prisma.user.findMany;
  const seen: unknown[] = [];

  before(async () => {
    mongo = await MongoMemoryServer.create({
      binary: { downloadDir: join(process.cwd(), '.cache', 'mongodb-binaries') },
      instance: { ip: '127.0.0.1' },
    });
    await mongoose.connect(mongo.getUri(), { dbName: 'unilink-feed-reactors-http-tests' });
    await Promise.all([Like.init(), Post.init(), Comment.init()]);
    (prisma.user as any).findUnique = async (args: any) =>
      args.where.id === VIEWER ? { id: VIEWER, deletedAt: null, role: 'student' } : null;
    (prisma.user as any).findMany = async (args: any) => {
      assert.deepEqual(args.select, { id: true, fullName: true, photoUrl: true });
      return args.where.id.in
        .filter((id: string) => directory.has(id))
        .map((id: string) => {
          const { id: uid, fullName, photoUrl } = directory.get(id)!;
          return { id: uid, fullName, photoUrl };
        });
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
    (prisma.user as any).findMany = originalFindMany;
    await new Promise<void>((resolve, reject) => http.close((e) => (e ? reject(e) : resolve())));
    await mongoose.disconnect();
    await mongo?.stop();
  });

  async function call(path: string, auth: string | null = `Bearer ${generateAccessToken({ userId: VIEWER, role: 'student' as any })}`) {
    const headers: Record<string, string> = {};
    if (auth !== null) headers.authorization = auth;
    const response = await fetch(`${origin}/api/v1/feed${path}`, {
      headers,
      signal: AbortSignal.timeout(5_000),
    });
    const body: any = await response.json();
    seen.push(body);
    return { status: response.status, body };
  }

  const post = (extra: Record<string, unknown> = {}) =>
    Post.create({ author_id: 'author', content: 'post', ...extra });
   const like = (postId: Types.ObjectId, userId: string, type: ReactionType, createdAt: Date, _id?: Types.ObjectId) =>
    Like.create({ ...(_id ? { _id } : {}), user_id: userId, post_id: postId, type, created_at: createdAt });
  const userIds = (body: any) => body.data.items.map((item: any) => item.user?.id);

  it('requires authentication', async () => {
    const p = await post();
    const r = await call(`/${p.id}/reactions`, null);
    assert.equal(r.status, 401);
    assert.deepEqual(r.body, { success: false, message: 'Unauthorized' });
  });

  it('lists newest first with public user fields and pages without duplicates or omissions', async () => {
    const p = await post();
    const tie = new Date('2025-01-01T00:00:03Z');
    await like(p._id, 'u1', 'like', new Date('2025-01-01T00:00:01Z'));
    await like(p._id, 'u2', 'love', new Date('2025-01-01T00:00:02Z'));
    await like(p._id, 'u3', 'funny', tie, new Types.ObjectId('000000000000000000000103'));
    await like(p._id, 'u4', 'support', tie, new Types.ObjectId('000000000000000000000104'));
    await like(p._id, 'u5', 'celebrate', new Date('2025-01-01T00:00:04Z'));
    // A comment reaction must never appear in the post list.
    const c = await Comment.create({ post_id: p._id, author_id: 'author', content: 'c' });
    await Like.create({ user_id: 'u1', comment_id: c._id, type: 'like' });

    const first = await call(`/${p.id}/reactions?limit=2`);
    assert.equal(first.status, 200);
    assert.equal(first.body.success, true);
    assert.deepEqual(userIds(first.body), ['u5', 'u4']);
    assert.deepEqual(Object.keys(first.body.data.items[0]).sort(), ['created_at', 'type', 'user']);
    assert.deepEqual(first.body.data.items[0].user, { id: 'u5', fullName: 'User 5', photoUrl: null });
    assert.equal(first.body.data.items[0].type, 'celebrate');
    assert.equal(typeof first.body.data.next_cursor, 'string');

    const second = await call(`/${p.id}/reactions?limit=2&cursor=${encodeURIComponent(first.body.data.next_cursor)}`);
    assert.deepEqual(userIds(second.body), ['u3', 'u2']);

    const third = await call(`/${p.id}/reactions?limit=2&cursor=${encodeURIComponent(second.body.data.next_cursor)}`);
    assert.deepEqual(userIds(third.body), ['u1']);
    assert.equal(third.body.data.next_cursor, null);
    assert.equal(third.body.data.items[0].user.photoUrl, 'u1.png');

    const all = await call(`/${p.id}/reactions`);
    assert.deepEqual(userIds(all.body), ['u5', 'u4', 'u3', 'u2', 'u1']);
    assert.equal(all.body.data.next_cursor, null);
  });

  it('filters by type and treats a legacy like without a type as like', async () => {
    const p = await post();
    await like(p._id, 'u1', 'like', new Date('2025-01-01T00:00:01Z'));
    await Like.collection.insertOne({
      user_id: 'u2', post_id: p._id, comment_id: null, created_at: new Date('2025-01-01T00:00:02Z'),
    } as any);
    await like(p._id, 'u3', 'love', new Date('2025-01-01T00:00:03Z'));

    const likes = await call(`/${p.id}/reactions?type=like`);
    assert.deepEqual(userIds(likes.body), ['u2', 'u1']);
    assert.deepEqual(likes.body.data.items.map((item: any) => item.type), ['like', 'like']);

    const loves = await call(`/${p.id}/reactions?type=love`);
    assert.deepEqual(userIds(loves.body), ['u3']);

    const none = await call(`/${p.id}/reactions?type=funny`);
    assert.deepEqual(none.body, { success: true, data: { items: [], next_cursor: null } });
  });

  it('keeps reactors whose account is gone with user null', async () => {
    const p = await post();
    await like(p._id, 'ghost', 'love', new Date('2025-01-01T00:00:01Z'));
    const r = await call(`/${p.id}/reactions`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.items.map((item: any) => [item.user, item.type]), [[null, 'love']]);
  });

  it('validates query and ids with the standard 400 body', async () => {
    const p = await post();
    for (const path of [
      `/${p.id}/reactions?limit=0`,
      `/${p.id}/reactions?limit=51`,
      `/${p.id}/reactions?limit=abc`,
      `/${p.id}/reactions?type=LIKE`,
      `/${p.id}/reactions?type=nope`,
      `/not-an-id/reactions`,
    ]) {
      const r = await call(path);
      assert.equal(r.status, 400, path);
      assert.equal(r.body.success, false);
      assert.equal(r.body.message, 'Validation error');
      assert.ok(Array.isArray(r.body.errors));
    }
    const bad = await call(`/${p.id}/reactions?cursor=bad`);
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body, { success: false, message: 'Invalid cursor' });
  });

  it('answers 404 for missing and tombstoned posts before checking the cursor', async () => {
    const dead = await post({ deleted_at: new Date() });
    const missing = new Types.ObjectId().toString();
    for (const id of [dead.id, missing]) {
      for (const query of ['', '?cursor=bad']) {
        const r = await call(`/${id}/reactions${query}`);
        assert.equal(r.status, 404);
        assert.deepEqual(r.body, { success: false, message: 'Post not found' });
      }
    }
  });

  it('keeps the reaction mutation routes and the like routes reachable', async () => {
    const p = await post();
    const put = await fetch(`${origin}/api/v1/feed/${p.id}/reaction`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${generateAccessToken({ userId: VIEWER, role: 'student' as any })}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ type: 'love' }),
    });
    assert.equal(put.status, 200);
    const list = await call(`/${p.id}/reactions`);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.items.map((item: any) => [item.type, item.user]), [['love', null]]);
  });
});