import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import prisma from "../src/config/postgres.js";
import app from "../src/app.js";
import Comment from "../src/modules/feed/models/Comment.js";
import Like from "../src/modules/feed/models/Like.js";
import Post from "../src/modules/feed/models/Post.js";
import { generateAccessToken } from "../src/utils/jwt.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const users = new Map([[A, "Alice"], [B, "Bob"]]);

describe("feed comment HTTP API at /api/v1/feed", () => {
  let mongo: MongoMemoryServer;
  let http: Server;
  let origin: string;
  const originalFindUnique = prisma.user.findUnique;
  const originalFindMany = prisma.user.findMany;

  before(async () => {
    mongo = await MongoMemoryServer.create({
      binary: { downloadDir: join(process.cwd(), ".cache", "mongodb-binaries") },
      instance: { ip: "127.0.0.1" },
    });
    await mongoose.connect(mongo.getUri(), { dbName: "unilink-feed-comment-http" });
    await Promise.all([Post.init(), Comment.init(), Like.init()]);
    (prisma.user as any).findUnique = async ({ where }: any) => {
      const name = users.get(where.id);
      return name ? { id: where.id, deletedAt: null, role: "student", fullName: name, photoUrl: `${name.toLowerCase()}.png` } : null;
    };
    (prisma.user as any).findMany = async (args: any) => {
      assert.deepEqual(args.select, { id: true, fullName: true, photoUrl: true });
      return args.where.id.in.flatMap((id: string) => users.has(id) ? [{ id, fullName: users.get(id), photoUrl: `${users.get(id)!.toLowerCase()}.png` }] : []);
    };
    http = createServer(app);
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    assert.ok(address && typeof address !== "string");
    origin = `http://127.0.0.1:${address.port}/api/v1/feed`;
  });
  beforeEach(async () => {
    await Promise.all([Post.deleteMany({}), Comment.deleteMany({}), Like.deleteMany({})]);
  });
  after(async () => {
    (prisma.user as any).findUnique = originalFindUnique;
    (prisma.user as any).findMany = originalFindMany;
    await new Promise<void>((resolve, reject) => http.close((error) => error ? reject(error) : resolve()));
    await mongoose.disconnect();
    await mongo?.stop();
  });

  const request = async (path: string, options: { method?: string; user?: string; auth?: boolean; body?: unknown } = {}) => {
    const headers: Record<string, string> = {};
    if (options.auth !== false) headers.authorization = `Bearer ${generateAccessToken({ userId: options.user ?? A, role: "student" as any })}`;
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${origin}${path}`, { method: options.method ?? "GET", headers, body: options.body === undefined ? undefined : JSON.stringify(options.body), signal: AbortSignal.timeout(5000) });
    const body = await response.json();
    assertHygienic(body);
    return { response, body };
  };
  const assertHygienic = (value: unknown, path = "body") => {
    if (Array.isArray(value)) return value.forEach((item, i) => assertHygienic(item, `${path}[${i}]`));
    if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) {
      assert.equal(["_id", "__v", "author_id", "reply_to_user_id", "password", "email"].includes(key), false, `${path}.${key}`);
      assertHygienic(child, `${path}.${key}`);
    }
  };
  const seed = async () => {
    const post = await Post.create({ author_id: A, content: "Post", deleted_at: null });
    return { post, comment: await Comment.create({ post_id: post._id, author_id: A, content: "Original" }) };
  };

  describe("authentication, edit, and delete", () => {
    it("returns the middleware 401 body for all comment endpoints", async () => {
      const id = new mongoose.Types.ObjectId();
      for (const [path, method, body] of [[`/comments/${id}`, "PATCH", { content: "x" }], [`/comments/${id}`, "DELETE", undefined], [`/comments/${id}/replies`, "GET", undefined], [`/${id}/comments`, "POST", { content: "x" }], [`/${id}/comments`, "GET", undefined]] as const) {
        const { response, body: result } = await request(path, { method, body, auth: false });
        assert.equal(response.status, 401);
        assert.deepEqual(result, { success: false, message: "Unauthorized" });
      }
    });

    it("edits with trimmed public DTO; rejects non-owner, missing, deleted, tombstoned, and invalid bodies", async () => {
      const { post, comment } = await seed();
      let result = await request(`/comments/${comment.id}`, { method: "PATCH", body: { content: "  changed  " } });
      assert.equal(result.response.status, 200);
      assert.equal(result.body.data.content, "changed");
      assert.equal(result.body.data.is_edited, true);
      assert.deepEqual(result.body.data.author, { id: A, fullName: "Alice", photoUrl: "alice.png" });
      result = await request(`/comments/${comment.id}`, { method: "PATCH", user: B, body: { content: "intrude" } });
      assert.equal(result.response.status, 403);
      assert.deepEqual(result.body, { success: false, message: "You are not allowed to edit this comment" });
      assert.equal((await Comment.findById(comment._id))?.content, "changed");
      for (const body of [{ content: "" }, { content: "   " }, { content: "x".repeat(1501) }, undefined]) {
        result = await request(`/comments/${comment.id}`, { method: "PATCH", body });
        assert.equal(result.response.status, 400);
        assert.deepEqual(Object.keys(result.body).sort(), ["errors", "message", "success"]);
        assert.equal(result.body.message, "Validation error");
      }
      result = await request(`/comments/not-an-id`, { method: "PATCH", body: { content: "x" } });
      assert.equal(result.response.status, 400);
      assert.equal(result.body.message, "Validation error");
      const missing = await request(`/comments/${new mongoose.Types.ObjectId()}`, { method: "PATCH", body: { content: "x" } });
      assert.deepEqual(missing.body, { success: false, message: "Comment not found" });
      await Comment.updateOne({ _id: comment._id }, { is_deleted: true });
      assert.equal((await request(`/comments/${comment.id}`, { method: "PATCH", body: { content: "x" } })).response.status, 404);
      await Comment.updateOne({ _id: comment._id }, { is_deleted: false });
      await Post.updateOne({ _id: post._id }, { deleted_at: new Date() });
      assert.equal((await request(`/comments/${comment.id}`, { method: "PATCH", body: { content: "x" } })).response.status, 404);
    });

    it("hard deletes, placeholders parents, cascades last child, and protects both owners", async () => {
      const { post, comment: root } = await seed();
      let res = await request(`/comments/${root.id}`, { method: "DELETE" });
      assert.equal(res.response.status, 200);
      assert.deepEqual(res.body.data, { id: root.id, deleted: true, placeholder: false, removed_ids: [root.id] });
      const top = await Comment.create({ post_id: post._id, author_id: A, content: "Thread", reply_count: 1 });
      const child = await Comment.create({ post_id: post._id, author_id: B, parent_comment_id: top._id, content: "reply" });
      res = await request(`/comments/${top.id}`, { method: "DELETE" });
      assert.equal(res.body.data.placeholder, true);
      let denied = await request(`/comments/${child.id}`, { method: "DELETE", user: A });
      assert.deepEqual(denied.body, { success: false, message: "You are not allowed to delete this comment" });
      assert.ok(await Comment.findById(child._id));
      const otherTop = await Comment.create({ post_id: post._id, author_id: B, content: "owned by B" });
      denied = await request(`/comments/${otherTop.id}`, { method: "DELETE", user: A });
      assert.deepEqual(denied.body, { success: false, message: "You are not allowed to delete this comment" });
      assert.ok(await Comment.findById(otherTop._id));
      res = await request(`/comments/${child.id}`, { method: "DELETE", user: B });
      assert.deepEqual(res.body.data.removed_ids.sort(), [child.id, top.id].sort());
      const missing = await request(`/comments/${new mongoose.Types.ObjectId()}`, { method: "DELETE" });
      assert.equal(missing.response.status, 404);
      assert.equal((await request(`/comments/${root.id}`, { method: "DELETE" })).response.status, 404);
    });
  });

  describe("create comments", () => {
    it("creates roots, resolves legacy replies, prioritizes reply_to, validates IDs, and scopes parents to the post", async () => {
      const { post } = await seed();
      let res = await request(`/${post.id}/comments`, { method: "POST", body: { content: " Root " } });
      assert.equal(res.response.status, 201);
      const rootId = res.body.data.id;
      const legacyTarget = await Comment.create({ post_id: post._id, author_id: B, parent_comment_id: rootId, content: "target" });
      res = await request(`/${post.id}/comments`, { method: "POST", body: { content: "legacy", parent_comment_id: legacyTarget.id } });
      assert.equal(res.response.status, 201);
      assert.equal(res.body.data.parent_comment_id, rootId);
      assert.equal(res.body.data.reply_to_user_name, "Bob");
      const anotherRoot = await Comment.create({ post_id: post._id, author_id: A, content: "other root" });
      res = await request(`/${post.id}/comments`, { method: "POST", body: { content: "precedence", parent_comment_id: anotherRoot.id, reply_to_comment_id: legacyTarget.id } });
      assert.equal(res.body.data.parent_comment_id, rootId);
      res = await request(`/${post.id}/comments`, { method: "POST", body: { content: "bad", reply_to_comment_id: "bad" } });
      assert.equal(res.response.status, 400);
      const secondPost = await Post.create({ author_id: A, content: "Other post" });
      const foreign = await Comment.create({ post_id: secondPost._id, author_id: A, content: "foreign" });
      res = await request(`/${post.id}/comments`, { method: "POST", body: { content: "bad parent", reply_to_comment_id: foreign.id } });
      assert.equal(res.response.status, 404);
      assert.equal(res.body.message, "Parent comment not found");
    });
  });

  describe("comment likes", () => {
    it("likes and unlikes a comment, then rejects a duplicate unlike", async () => {
      const { comment } = await seed();
      let res = await request(`/comments/${comment.id}/like`, { method: "POST" });
      assert.equal(res.response.status, 201);
      assert.deepEqual(res.body, { success: true, data: { liked: true, like_count: 1 } });

      res = await request(`/comments/${comment.id}/like`, { method: "DELETE" });
      assert.equal(res.response.status, 200);
      assert.deepEqual(res.body, { success: true, data: { liked: false, like_count: 0 } });

      res = await request(`/comments/${comment.id}/like`, { method: "DELETE" });
      assert.equal(res.response.status, 404);
      assert.deepEqual(res.body, { success: false, message: "Comment not liked" });
    });
  });

  describe("replies pagination and route precedence", () => {
    it("pages oldest first with stable tie cursors, defaults to five, and validates query/errors", async () => {
      const { post, comment: parent } = await seed();
      const date = new Date("2025-01-01T00:00:00.000Z");
      const rows = await Promise.all(Array.from({ length: 7 }, (_, i) => Comment.create({ post_id: post._id, author_id: B, parent_comment_id: parent._id, reply_to_user_id: A, content: `r${i}`, created_at: i < 2 ? date : new Date(date.getTime() + i * 1000) })));
      await Like.create({ user_id: A, comment_id: rows[0]._id });
      let res = await request(`/comments/${parent.id}/replies?limit=2`);
      assert.equal(res.body.data.items[0].my_reaction, "like");
      assert.equal(res.body.data.items[0].reply_to_user_name, "Alice");
      const collected = [...res.body.data.items];
      while (res.body.data.next_cursor) {
        res = await request(`/comments/${parent.id}/replies?limit=2&cursor=${encodeURIComponent(res.body.data.next_cursor)}`);
        collected.push(...res.body.data.items);
      }
      assert.deepEqual(collected.map((item) => item.id), rows.map((row) => row.id));
      assert.equal(res.body.data.next_cursor, null);
      res = await request(`/comments/${parent.id}/replies`);
      assert.equal(res.body.data.items.length, 5);
      assert.ok(res.body.data.next_cursor);
      for (const limit of [0, 51, "abc"]) {
        res = await request(`/comments/${parent.id}/replies?limit=${limit}`);
        assert.equal(res.response.status, 400);
        assert.deepEqual(Object.keys(res.body).sort(), ["errors", "message", "success"]);
      }
      res = await request(`/comments/${parent.id}/replies?cursor=bad`);
      assert.equal(res.response.status, 400);
      assert.equal(res.body.message, "Invalid cursor");
      const missing = await request(`/comments/${new mongoose.Types.ObjectId()}/replies`);
      assert.equal(missing.response.status, 404);
      assert.equal(missing.body.message, "Comment not found");
      await Comment.updateOne({ _id: parent._id }, { is_deleted: true, content: "" });
      res = await request(`/comments/${parent.id}/replies`);
      assert.equal(res.response.status, 200);
      assert.equal(res.body.data.items.length, 5);
      const nestedReply = await Comment.create({ post_id: post._id, author_id: A, parent_comment_id: parent._id, content: "nested id" });
      res = await request(`/comments/${nestedReply.id}/replies`);
      assert.equal(res.response.status, 404);
      assert.equal(res.body.message, "Comment not found");
      await Post.updateOne({ _id: post._id }, { deleted_at: new Date() });
      res = await request(`/comments/${parent.id}/replies`);
      assert.equal(res.response.status, 404);
      assert.equal(res.body.message, "Comment not found");
    });

    it("keeps post and like routes reachable and distinguishes comment authorization", async () => {
      const { post, comment } = await seed();
      let res = await request(`/${post.id}`, { method: "PATCH", body: { content: "edited post" } });
      assert.equal(res.response.status, 200);
      assert.equal((await request(`/${post.id}/like`, { method: "POST" })).response.status, 201);
      assert.equal((await request(`/${post.id}/like`, { method: "DELETE" })).response.status, 200);
      res = await request(`/comments/${comment.id}`, { method: "DELETE", user: B });
      assert.equal(res.body.message, "You are not allowed to delete this comment");
    });
  });
});
