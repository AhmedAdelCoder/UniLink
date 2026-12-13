import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import prisma from '../src/config/postgres.js';
import app from '../src/app.js';
import Post from '../src/modules/feed/models/Post.js';
import { generateAccessToken } from '../src/utils/jwt.js';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const people = new Map([
  [OWNER, { id: OWNER, fullName: 'Owner', photoUrl: 'owner.png' }],
  [OTHER, { id: OTHER, fullName: 'Other', photoUrl: null }],
]);
const FORBIDDEN_KEYS = new Set(['_id', '__v', 'author_id', 'password', 'email', 'deleted_at', 'cleanup_state']);
const url = (n: number) => `https://cdn.example.com/img-${n}.png`;
const eleven = Array.from({ length: 11 }, (_, i) => url(i));
const ten = eleven.slice(0, 10);
const ownerDto = { id: OWNER, fullName: 'Owner', photoUrl: 'owner.png' };

describe('feed post create/edit with multiple images over HTTP', () => {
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
    await mongoose.connect(mongo.getUri(), { dbName: 'unilink-feed-post-http-tests' });
    await Post.init();
    (prisma.user as any).findUnique = async (args: any) => {
      const person = people.get(args.where.id);
      return person ? { ...person, deletedAt: null, role: 'student' } : null;
    };
    (prisma.user as any).findMany = async (args: any) => {
      assert.deepEqual(args.select, { id: true, fullName: true, photoUrl: true });
      return args.where.id.in.filter((id: string) => people.has(id)).map((id: string) => people.get(id));
    };
    http = createServer(app);
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    assert.ok(address && typeof address !== 'string');
    origin = `http://127.0.0.1:${address.port}`;
  });
  beforeEach(async () => {
    seen.length = 0;
    await Post.deleteMany({});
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

  async function call(
    path: string,
    options: { method?: string; user?: string; auth?: string | null; body?: unknown } = {},
  ) {
    const headers: Record<string, string> = {};
    if (options.auth !== null) {
      headers.authorization =
        options.auth ?? `Bearer ${generateAccessToken({ userId: options.user ?? OWNER, role: 'student' as any })}`;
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

  const makePost = (extra: Record<string, unknown> = {}) =>
    Post.create({ author_id: OWNER, content: 'post', ...extra });
  const assertValidation = (r: { status: number; body: any }, label: string) => {
    assert.equal(r.status, 400, label);
    assert.equal(r.body.success, false, label);
    assert.equal(r.body.message, 'Validation error', label);
    assert.ok(Array.isArray(r.body.errors), label);
  };

  it('requires authentication to create and edit posts', async () => {
    const p = await makePost();
    const create = await call('/', { method: 'POST', auth: null, body: { content: 'x' } });
    const edit = await call(`/${p.id}`, { method: 'PATCH', auth: null, body: { content: 'x' } });
    for (const r of [create, edit]) {
      assert.equal(r.status, 401);
      assert.deepEqual(r.body, { success: false, message: 'Unauthorized' });
    }
    assert.equal(await Post.countDocuments({}), 1);
    assert.equal((await Post.findById(p._id).lean())?.edited_at, null);
  });

  it('creates posts with image_urls, legacy image_url, both, and none', async () => {
    const many = await call('/', { method: 'POST', body: { content: 'many', image_urls: [url(1), url(2)] } });
    assert.equal(many.status, 201);
    assert.deepEqual(many.body.data.image_urls, [url(1), url(2)]);
    assert.equal(many.body.data.image_url, url(1));
    const stored: any = await Post.findById(many.body.data.id).lean();
    assert.deepEqual(stored.image_urls, [url(1), url(2)]);
    assert.equal(stored.image_url, url(1));

    const legacy = await call('/', { method: 'POST', body: { content: 'legacy', image_url: url(3) } });
    assert.equal(legacy.status, 201);
    assert.deepEqual(legacy.body.data.image_urls, [url(3)]);
    assert.equal(legacy.body.data.image_url, url(3));

    const both = await call('/', {
      method: 'POST',
      body: { content: 'both', image_url: url(4), image_urls: [url(5), url(6)] },
    });
    assert.equal(both.status, 201);
    assert.deepEqual(both.body.data.image_urls, [url(5), url(6)]);
    assert.equal(both.body.data.image_url, url(5));

    const none = await call('/', { method: 'POST', body: { content: 'none' } });
    assert.equal(none.status, 201);
    assert.deepEqual(none.body.data.image_urls, []);
    assert.equal(none.body.data.image_url, null);
    assert.deepEqual(none.body.data.author, ownerDto);
  });

  it('enforces the 10-image limit and rejects non-http, malformed and oversized URLs on create', async () => {
    const ok = await call('/', { method: 'POST', body: { content: 'ten', image_urls: ten } });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.image_urls.length, 10);

    assertValidation(
      await call('/', { method: 'POST', body: { content: 'eleven', image_urls: eleven } }),
      'eleven images',
    );
    const bad = [
      'not-a-url',
      'javascript:alert(1)',
      'ftp://cdn.example.com/a.png',
      `https://cdn.example.com/${'a'.repeat(2050)}`,
    ];
    for (const value of bad) {
      const label = value.slice(0, 30);
      assertValidation(await call('/', { method: 'POST', body: { content: 'x', image_urls: [value] } }), `image_urls ${label}`);
      assertValidation(await call('/', { method: 'POST', body: { content: 'x', image_url: value } }), `image_url ${label}`);
    }
    assert.equal(await Post.countDocuments({}), 1);
  });

  it('replaces and reorders images and mirrors the first one into image_url', async () => {
    const p = await makePost({ image_url: url(1), image_urls: [url(1)] });
    let r = await call(`/${p.id}`, { method: 'PATCH', body: { image_urls: [url(3), url(4), url(5)] } });
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
    assert.deepEqual(r.body.data.image_urls, [url(3), url(4), url(5)]);
    assert.equal(r.body.data.image_url, url(3));
    assert.equal(r.body.data.is_edited, true);
    assert.equal(typeof r.body.data.updated_at, 'string');
    assert.deepEqual(r.body.data.author, ownerDto);
    let stored: any = await Post.findById(p._id).lean();
    assert.equal(stored.image_url, url(3));
    assert.ok(stored.edited_at instanceof Date);

    r = await call(`/${p.id}`, { method: 'PATCH', body: { image_urls: [url(5), url(3)] } });
    assert.deepEqual(r.body.data.image_urls, [url(5), url(3)]);
    assert.equal(r.body.data.image_url, url(5));
    stored = await Post.findById(p._id).lean();
    assert.equal(stored.image_url, url(5));
  });

  it('clears images with an empty array, even on a legacy post that only has image_url', async () => {
    const { insertedId } = await Post.collection.insertOne({
      author_id: OWNER, content: 'legacy', image_url: url(9), skills_tags: [],
      like_count: 0, comment_count: 0, deleted_at: null, created_at: new Date(), updated_at: new Date(),
    } as any);
    const r = await call(`/${insertedId}`, { method: 'PATCH', body: { image_urls: [] } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.image_urls, []);
    assert.equal(r.body.data.image_url, null);
    const stored: any = await Post.collection.findOne({ _id: insertedId });
    assert.equal(stored.image_url, null);
    assert.deepEqual(stored.image_urls, []);
  });

  it('keeps the legacy image_url field working for edits', async () => {
    const p = await makePost();
    let r = await call(`/${p.id}`, { method: 'PATCH', body: { image_url: url(1) } });
    assert.deepEqual(r.body.data.image_urls, [url(1)]);
    assert.equal(r.body.data.image_url, url(1));
    r = await call(`/${p.id}`, { method: 'PATCH', body: { image_url: null } });
    assert.deepEqual(r.body.data.image_urls, []);
    assert.equal(r.body.data.image_url, null);
    r = await call(`/${p.id}`, { method: 'PATCH', body: { image_url: url(7), image_urls: [url(8), url(9)] } });
    assert.deepEqual(r.body.data.image_urls, [url(8), url(9)]);
    assert.equal(r.body.data.image_url, url(8));
  });

  it('leaves images untouched on content-only and tags-only edits and marks the post edited', async () => {
    const p = await makePost({ content: 'orig', image_url: url(1), image_urls: [url(1), url(2)], skills_tags: ['a'] });
    let r = await call(`/${p.id}`, { method: 'PATCH', body: { content: '  new  ' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.content, 'new');
    assert.deepEqual(r.body.data.image_urls, [url(1), url(2)]);
    assert.equal(r.body.data.image_url, url(1));
    assert.equal(r.body.data.is_edited, true);
    r = await call(`/${p.id}`, { method: 'PATCH', body: { skills_tags: ['x', 'y'] } });
    assert.deepEqual(r.body.data.skills_tags, ['x', 'y']);
    assert.equal(r.body.data.content, 'new');
    assert.deepEqual(r.body.data.image_urls, [url(1), url(2)]);
  });

  it('rejects invalid edits without changing the post', async () => {
    const p = await makePost({ content: 'orig', image_url: url(1), image_urls: [url(1)], skills_tags: ['a'] });
    const bodies: unknown[] = [
      {},
      { image_urls: eleven },
      { image_urls: ['nope'] },
      { image_url: 'javascript:alert(1)' },
      { content: '' },
      { content: '   ' },
      { skills_tags: Array.from({ length: 11 }, (_, i) => `t${i}`) },
    ];
    for (const body of bodies) {
      assertValidation(await call(`/${p.id}`, { method: 'PATCH', body }), JSON.stringify(body).slice(0, 40));
    }
    assertValidation(await call(`/${p.id}`, { method: 'PATCH' }), 'no body');
    const stored: any = await Post.findById(p._id).lean();
    assert.equal(stored.content, 'orig');
    assert.deepEqual(stored.image_urls, [url(1)]);
    assert.deepEqual(stored.skills_tags, ['a']);
    assert.equal(stored.edited_at, null);
  });

  it('allows only the owner to edit and answers 404 for missing and deleted posts', async () => {
    const p = await makePost({ content: 'orig', image_url: url(1), image_urls: [url(1)] });
    const forbidden = await call(`/${p.id}`, {
      method: 'PATCH', user: OTHER, body: { content: 'hijack', image_urls: [url(2)] },
    });
    assert.equal(forbidden.status, 403);
    assert.deepEqual(forbidden.body, { success: false, message: 'You are not allowed to update this post' });
    const stored: any = await Post.findById(p._id).lean();
    assert.equal(stored.content, 'orig');
    assert.deepEqual(stored.image_urls, [url(1)]);
    assert.equal(stored.edited_at, null);

    const dead = await makePost({ deleted_at: new Date() });
    for (const id of [new mongoose.Types.ObjectId().toString(), dead.id]) {
      const r = await call(`/${id}`, { method: 'PATCH', body: { content: 'x' } });
      assert.equal(r.status, 404);
      assert.deepEqual(r.body, { success: false, message: 'Post not found' });
    }
    assertValidation(await call('/not-an-id', { method: 'PATCH', body: { content: 'x' } }), 'bad id');
  });

  it('lists images in GET /feed for other viewers', async () => {
    await makePost({ image_url: url(1), image_urls: [url(1), url(2)] });
    const r = await call('/?limit=5', { user: OTHER });
    assert.equal(r.status, 200);
    const item = r.body.data.items[0];
    assert.deepEqual(item.image_urls, [url(1), url(2)]);
    assert.equal(item.image_url, url(1));
    assert.equal(item.my_reaction, null);
    assert.deepEqual(item.author, ownerDto);
  });
});