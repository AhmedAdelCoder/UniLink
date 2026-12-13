import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import { join } from "node:path";
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import prisma from "../src/config/postgres.js";
import {
  createComment,
  deleteComment,
  editComment,
  getReplies,
} from "../src/modules/feed/comment.service.js";
import Comment from "../src/modules/feed/models/Comment.js";
import Like from "../src/modules/feed/models/Like.js";
import Post from "../src/modules/feed/models/Post.js";
import type { ReactionType } from "../src/modules/feed/reaction.constants.js";
import { isTransactionSupported } from "../src/utils/transaction.js";

const owner = "owner";
const other = "other";
const viewer = "viewer";
const userRows = [
  {
    id: owner,
    fullName: "Owner Name",
    photoUrl: "owner.png",
    privateField: "secret",
  },
  { id: other, fullName: "Other Name", photoUrl: null, privateField: "secret" },
  {
    id: viewer,
    fullName: "Viewer Name",
    photoUrl: null,
    privateField: "secret",
  },
];
const originalFindMany = prisma.user.findMany;
const originalFindUnique = prisma.user.findUnique;

function installPrismaStub() {
  (prisma.user as any).findUnique = async (args: any) => {
    assert.deepEqual(args.select, { id: true, fullName: true, photoUrl: true });
    const user = userRows.find((row) => row.id === args.where.id);
    return user ? { id: user.id, fullName: user.fullName, photoUrl: user.photoUrl } : null;
  };
  (prisma.user as any).findMany = async (args: any) => {
    assert.deepEqual(args.select, { id: true, fullName: true, photoUrl: true });
    return userRows
      .filter((user) => args.where.id.in.includes(user.id))
      .map(({ id, fullName, photoUrl }) => ({ id, fullName, photoUrl }));
  };
}
function restorePrismaStub() {
  (prisma.user as any).findMany = originalFindMany;
  (prisma.user as any).findUnique = originalFindUnique;
}

function defineScenarios() {
  let postId: Types.ObjectId;
  async function seedPost(tombstoned = false) {
    const post = await Post.create({
      author_id: owner,
      content: "Post",
      comment_count: 0,
      deleted_at: tombstoned ? new Date() : null,
    });
    postId = post._id;
    return post;
  }
  async function seedComment(fields: Record<string, unknown> = {}) {
    const doc = await Comment.create({
      post_id: postId,
      author_id: owner,
      content: "Original",
      ...fields,
    });
    await Post.updateOne({ _id: postId }, { $inc: { comment_count: 1 } });
    return doc;
  }
  async function like(
    commentId: Types.ObjectId,
    userId = viewer,
    type: ReactionType = "love",
  ) {
    return Like.create({ user_id: userId, comment_id: commentId, type });
  }
  async function appError(
    promise: Promise<unknown>,
    statusCode: number,
    message?: string,
  ) {
    await assert.rejects(
      promise,
      (error: any) =>
        error?.name === "AppError" &&
        error.statusCode === statusCode &&
        (!message || error.message === message),
    );
  }
  async function assertThreadIntegrity(currentPostId: Types.ObjectId) {
    const comments = await Comment.find({ post_id: currentPostId }).lean();
    assert.equal((await Post.findById(currentPostId))?.comment_count, comments.length);
    for (const reply of comments.filter((item) => item.parent_comment_id))
      assert.ok(await Comment.exists({ _id: reply.parent_comment_id }));
    for (const top of comments.filter((item) => !item.parent_comment_id)) {
      const replies = await Comment.countDocuments({ parent_comment_id: top._id });
      assert.equal(top.reply_count, replies);
      assert.ok(!top.is_deleted || replies > 0);
    }
  }

  it("edits content and maps only public author, reaction, and reply target", async () => {
    await seedPost();
    const c = await seedComment({
      reply_to_user_id: other,
      reply_to_comment_id: new Types.ObjectId(),
    });
    await like(c._id, owner);
    const result = await editComment(owner, c.id, {
      content: "  Edited body  ",
    });
    assert.equal(result.content, "Edited body");
    assert.equal(result.is_edited, true);
    assert.ok(result.updated_at instanceof Date);
    assert.deepEqual(result.author, {
      id: owner,
      fullName: "Owner Name",
      photoUrl: "owner.png",
    });
    assert.equal(result.my_reaction, "love");
    assert.equal(result.reply_to_user_name, "Other Name");
    assert.deepEqual(
      Object.keys(result).sort(),
      [
        "author",
        "content",
        "created_at",
        "id",
        "is_deleted",
        "is_edited",
        "like_count",
        "liked_by_me",
        "my_reaction",
        "parent_comment_id",
        "post_id",
        "reaction_counts",
        "reply_count",
        "reply_to_comment_id",
        "reply_to_user_name",
        "updated_at",
      ].sort(),
    );
    assert.equal((await Comment.findById(c._id))?.content, "Edited body");
  });

  it("paginates replies by created_at and _id and returns public DTOs", async () => {
    const post = await seedPost();
    const parent = await seedComment({ author_id: owner });
    const tie = new Date("2025-01-01T00:00:00.000Z");
    const rows = await Promise.all(Array.from({ length: 5 }, (_, index) => Comment.create({
      post_id: post._id,
      author_id: index % 2 ? other : owner,
      parent_comment_id: parent._id,
      reply_to_user_id: other,
      content: `Reply ${index}`,
      created_at: index < 2 ? tie : new Date(tie.getTime() + index * 1000),
    })));
    await like(rows[0]._id);
    const first = await getReplies(viewer, parent.id, 2);
    const second = await getReplies(viewer, parent.id, 2, first.next_cursor!);
    const third = await getReplies(viewer, parent.id, 2, second.next_cursor!);
    assert.deepEqual([...first.items, ...second.items, ...third.items].map((item) => item.id), rows.map((row) => row.id));
    assert.equal(third.next_cursor, null);
    assert.equal(first.items[0].my_reaction, "love");
    assert.equal(first.items[0].reply_to_user_name, "Other Name");
    assert.deepEqual(Object.keys(first.items[0]).sort(), ["author", "content", "created_at", "id", "is_deleted", "is_edited", "like_count", "liked_by_me", "my_reaction", "parent_comment_id", "post_id", "reaction_counts", "reply_count", "reply_to_comment_id", "reply_to_user_name", "updated_at"].sort());
  });

  it("allows placeholder parents and hides replies for missing, reply, tombstoned parents before cursor validation", async () => {
    const post = await seedPost();
    const parent = await seedComment({ is_deleted: true, content: "", reply_count: 1 });
    await Comment.create({ post_id: post._id, author_id: other, parent_comment_id: parent._id, content: "Visible reply" });
    assert.equal((await getReplies(viewer, parent.id, 5)).items.length, 1);
    await appError(getReplies(viewer, new Types.ObjectId().toString(), 5, "bad"), 404, "Comment not found");
    const reply = await Comment.findOne({ parent_comment_id: parent._id });
    await appError(getReplies(viewer, reply!.id, 5), 404, "Comment not found");
    await Post.updateOne({ _id: post._id }, { deleted_at: new Date() });
    await appError(getReplies(viewer, parent.id, 5), 404, "Comment not found");
  });

  it("rejects malformed reply cursors", async () => {
    await seedPost();
    const parent = await seedComment();
    await assert.rejects(getReplies(viewer, parent.id, 5, "bad"), (error: any) => error?.statusCode === 400 && error.message === "Invalid cursor");
  });

  it("uses the default like reaction and returns null for missing public users", async () => {
    await seedPost();
    const c = await seedComment();
    await Like.collection.insertOne({
      user_id: owner,
      comment_id: c._id,
      post_id: null,
      created_at: new Date(),
    } as any);
    const result = await editComment(owner, c.id, { content: "updated" });
    assert.equal(result.my_reaction, "like");

    const ghost = await seedComment({ author_id: "ghost", reply_to_user_id: "unknown-user" });
    const ghostResult = await editComment("ghost", ghost.id, { content: "updated" });
    assert.equal(ghostResult.author, null);
    assert.equal(ghostResult.reply_to_user_name, null);
  });

  it("rejects edit for missing, deleted, tombstoned post, and non-owner without mutation", async () => {
    await seedPost();
    await appError(
      editComment(owner, new Types.ObjectId().toString(), { content: "new" }),
      404,
      "Comment not found",
    );
    const deleted = await seedComment({ is_deleted: true, content: "" });
    await appError(
      editComment(owner, deleted.id, { content: "new" }),
      404,
      "Comment not found",
    );
    const foreign = await seedComment();
    await appError(
      editComment(other, foreign.id, { content: "new" }),
      403,
      "You are not allowed to edit this comment",
    );
    assert.equal((await Comment.findById(foreign._id))?.content, "Original");
    const tombstone = await seedPost(true);
    const onDeletedPost = await Comment.create({
      post_id: tombstone._id,
      author_id: owner,
      content: "body",
    });
    await appError(
      editComment(owner, onDeletedPost.id, { content: "new" }),
      404,
      "Comment not found",
    );
  });

  it("rejects empty, whitespace, and overlong edit content", async () => {
    await seedPost();
    const c = await seedComment();
    for (const content of ["", "  \n ", "x".repeat(1501)])
      await appError(editComment(owner, c.id, { content }), 400);
    assert.equal((await Comment.findById(c._id))?.content, "Original");
  });

  it("creates a root comment with a public mapped DTO and increments the post", async () => {
    const post = await seedPost();
    const result = await createComment(owner, post.id, { content: "Root text" });
    assert.equal(typeof result.id, "string");
    assert.equal(result.post_id, post.id);
    assert.equal(result.parent_comment_id, null);
    assert.equal(result.reply_to_comment_id, null);
    assert.equal(result.reply_to_user_name, null);
    assert.equal(result.reply_count, 0);
    assert.equal(result.content, "Root text");
    assert.deepEqual(result.author, { id: owner, fullName: "Owner Name", photoUrl: "owner.png" });
    assert.equal("author_id" in result, false);
    assert.equal((await Post.findById(post._id))?.comment_count, 1);
    assert.equal(await Comment.countDocuments({ post_id: post._id }), 1);
  });

  it("creates a reply to a top-level comment and increments its thread count", async () => {
    const post = await seedPost();
    const root = await seedComment();
    const result = await createComment(other, post.id, { content: "Reply", parent_comment_id: root.id });
    assert.equal(result.parent_comment_id, root.id);
    assert.equal(result.reply_to_comment_id, null);
    assert.equal(result.reply_to_user_name, null);
    assert.equal((await Comment.findById(root._id))?.reply_count, 1);
    assert.equal((await Post.findById(post._id))?.comment_count, 2);
  });

  it("re-parents a legacy reply-to-reply under its root and records its direct target", async () => {
    const post = await seedPost();
    const root = await seedComment();
    const firstReply = await seedComment({ author_id: other, parent_comment_id: root._id });
    await Comment.updateOne({ _id: root._id }, { $set: { reply_count: 1 } });
    const result = await createComment(viewer, post.id, { content: "Nested", parent_comment_id: firstReply.id });
    assert.equal(result.parent_comment_id, root.id);
    assert.equal(result.reply_to_comment_id, firstReply.id);
    assert.equal(result.reply_to_user_name, "Other Name");
    assert.equal((await Comment.findById(firstReply._id))?.reply_count, 0);
    assert.equal((await Comment.findById(root._id))?.reply_count, 2);
  });

  it("uses reply_to_comment_id as target when the supplied parent conflicts", async () => {
    const post = await seedPost();
    const root = await seedComment();
    const firstReply = await seedComment({ author_id: other, parent_comment_id: root._id });
    const conflictingRoot = await seedComment({ reply_count: 0 });
    await Comment.updateOne({ _id: root._id }, { $set: { reply_count: 1 } });
    const result = await createComment(viewer, post.id, {
      content: "Explicit target",
      parent_comment_id: conflictingRoot.id,
      reply_to_comment_id: firstReply.id,
    });
    assert.equal(result.parent_comment_id, root.id);
    assert.equal(result.reply_to_comment_id, firstReply.id);
    assert.equal(result.reply_to_user_name, "Other Name");
    assert.equal((await Comment.findById(root._id))?.reply_count, 2);
    assert.equal((await Comment.findById(conflictingRoot._id))?.reply_count, 0);
  });

  it("allows a reply to a reply under a soft-deleted placeholder root", async () => {
    const post = await seedPost();
    const root = await seedComment({ is_deleted: true, content: "", reply_count: 1 });
    const reply = await seedComment({ parent_comment_id: root._id, author_id: other });
    const result = await createComment(viewer, post.id, { content: "Reply to reply", reply_to_comment_id: reply.id });
    assert.equal(result.parent_comment_id, root.id);
    assert.equal(result.reply_to_comment_id, reply.id);
    assert.equal(result.reply_to_user_name, "Other Name");
    assert.equal((await Comment.findById(root._id))?.reply_count, 2);
  });

  it("rejects invalid create targets and authors without changing comment or reply counts", async () => {
    const post = await seedPost();
    const root = await seedComment({ reply_count: 0 });
    const otherPost = await Post.create({ author_id: owner, content: "Other", comment_count: 1, deleted_at: null });
    const foreignTarget = await Comment.create({ post_id: otherPost._id, author_id: owner, content: "Foreign" });
    const deletedTarget = await seedComment({ is_deleted: true, content: "" });
    const tombstone = await Post.create({ author_id: owner, content: "Deleted", comment_count: 1, deleted_at: new Date() });
    const hiddenTarget = await Comment.create({ post_id: tombstone._id, author_id: owner, content: "Hidden" });
    const beforeCommentCount = (await Post.findById(post._id))?.comment_count;
    const beforeDocumentCount = await Comment.countDocuments({ post_id: post._id });

    await appError(createComment(owner, post.id, { content: "Missing", parent_comment_id: new Types.ObjectId().toString() }), 404, "Parent comment not found");
    await appError(createComment(owner, post.id, { content: "Foreign", parent_comment_id: foreignTarget.id }), 404, "Parent comment not found");
    await appError(createComment(owner, post.id, { content: "Deleted", parent_comment_id: deletedTarget.id }), 404, "Parent comment not found");
    await appError(createComment(owner, tombstone.id, { content: "On deleted post", parent_comment_id: hiddenTarget.id }), 404, "Post not found");
    await appError(createComment("unknown-author", post.id, { content: "Unknown" }), 404, "Author not found");
    assert.equal((await Post.findById(post._id))?.comment_count, beforeCommentCount);
    assert.equal(await Comment.countDocuments({ post_id: post._id }), beforeDocumentCount);
    assert.equal((await Comment.findById(root._id))?.reply_count, 0);
  });

  it("keeps thread invariants when creating a reply races a top-level delete", async () => {
    for (let round = 0; round < 20; round++) {
      const post = await seedPost();
      const root = await seedComment({ reply_count: 0 });
      const [creation] = await Promise.all([
        createComment(other, post.id, { content: "Racing reply", parent_comment_id: root.id }).then(
          (value) => ({ value }),
          (error) => ({ error }),
        ),
        deleteComment(owner, root.id),
      ]);
      if ("error" in creation) assert.ok(creation.error?.name === "AppError" && creation.error.statusCode === 404);
      await assertThreadIntegrity(post._id);
    }
  });

  it("keeps thread invariants when replying to a reply races its deletion under a placeholder", async () => {
    for (let round = 0; round < 20; round++) {
      const post = await seedPost();
      const root = await seedComment({ is_deleted: true, content: "", reply_count: 1 });
      const reply = await seedComment({ parent_comment_id: root._id });
      const [creation] = await Promise.all([
        createComment(other, post.id, { content: "Racing nested reply", reply_to_comment_id: reply.id }).then(
          (value) => ({ value }),
          (error) => ({ error }),
        ),
        deleteComment(owner, reply.id),
      ]);
      if ("error" in creation) assert.ok(creation.error?.name === "AppError" && creation.error.statusCode === 404);
      await assertThreadIntegrity(post._id);
    }
  });

  it("hard deletes a replyless top-level comment, likes, and post count", async () => {
    await seedPost();
    const c = await seedComment();
    await like(c._id);
    const result = await deleteComment(owner, c.id);
    assert.deepEqual(result, {
      id: c.id,
      deleted: true,
      placeholder: false,
      removed_ids: [c.id],
    });
    assert.equal(await Comment.findById(c._id), null);
    assert.equal(await Like.countDocuments({ comment_id: c._id }), 0);
    assert.equal((await Post.findById(postId))?.comment_count, 0);
  });

  it("keeps a soft-deleted placeholder with replies and does not change post count", async () => {
    await seedPost();
    const parent = await seedComment();
    const r1 = await seedComment({ parent_comment_id: parent._id });
    const r2 = await seedComment({ parent_comment_id: parent._id });
    await Comment.updateOne(
      { _id: parent._id },
      { $set: { reply_count: 2, like_count: 4 } },
    );
    await like(parent._id);
    const result = await deleteComment(owner, parent.id);
    assert.deepEqual(result, {
      id: parent.id,
      deleted: true,
      placeholder: true,
      removed_ids: [],
    });
    const placeholder = await Comment.findById(parent._id);
    assert.equal(placeholder?.is_deleted, true);
    assert.equal(placeholder?.content, "");
    assert.equal(placeholder?.like_count, 0);
    assert.equal(placeholder?.reply_count, 2);
    assert.ok(await Comment.findById(r1._id));
    assert.ok(await Comment.findById(r2._id));
    assert.equal(await Like.countDocuments({ comment_id: parent._id }), 0);
    assert.equal((await Post.findById(postId))?.comment_count, 3);
  });

  it("hard deletes a reply and decrements its parent and post counts", async () => {
    await seedPost();
    const parent = await seedComment({ reply_count: 1 });
    const reply = await seedComment({ parent_comment_id: parent._id });
    const result = await deleteComment(owner, reply.id);
    assert.deepEqual(result.removed_ids, [reply.id]);
    assert.equal(result.placeholder, false);
    assert.equal((await Comment.findById(parent._id))?.reply_count, 0);
    assert.equal((await Post.findById(postId))?.comment_count, 1);
  });

  it("removes the last reply and its placeholder parent", async () => {
    await seedPost();
    const parent = await seedComment({
      is_deleted: true,
      content: "",
      reply_count: 1,
    });
    const reply = await seedComment({ parent_comment_id: parent._id });
    await like(parent._id);
    const result = await deleteComment(owner, reply.id);
    assert.deepEqual(result.removed_ids, [reply.id, parent.id]);
    assert.equal(
      await Comment.countDocuments({ _id: { $in: [reply._id, parent._id] } }),
      0,
    );
    assert.equal(await Like.countDocuments({ comment_id: parent._id }), 0);
    assert.equal((await Post.findById(postId))?.comment_count, 0);
  });

  it("keeps a placeholder parent while other replies remain", async () => {
    await seedPost();
    const parent = await seedComment({
      is_deleted: true,
      content: "",
      reply_count: 2,
    });
    const reply = await seedComment({ parent_comment_id: parent._id });
    await seedComment({ parent_comment_id: parent._id });
    await deleteComment(owner, reply.id);
    assert.equal((await Comment.findById(parent._id))?.reply_count, 1);
  });

  it("rejects IDOR, missing, repeated, and tombstoned deletes without unauthorized changes", async () => {
    await seedPost();
    const parent = await seedComment({ reply_count: 1 });
    const reply = await seedComment({ parent_comment_id: parent._id });
    await appError(
      deleteComment(other, parent.id),
      403,
      "You are not allowed to delete this comment",
    );
    await appError(
      deleteComment(other, reply.id),
      403,
      "You are not allowed to delete this comment",
    );
    assert.ok(await Comment.findById(parent._id));
    assert.ok(await Comment.findById(reply._id));
    await appError(
      deleteComment(owner, new Types.ObjectId().toString()),
      404,
      "Comment not found",
    );
    await deleteComment(owner, reply.id);
    await appError(deleteComment(owner, reply.id), 404, "Comment not found");
    const tombstone = await seedPost(true);
    const hidden = await Comment.create({
      post_id: tombstone._id,
      author_id: owner,
      content: "hidden",
    });
    await appError(deleteComment(owner, hidden.id), 404, "Comment not found");
    assert.ok(await Comment.findById(hidden._id));
  });

  it("maintains comment and parent invariants during concurrent delete rounds", async () => {
    await seedPost();
    for (let round = 0; round < 20; round++) {
      const parent = await seedComment({ reply_count: 3 });
      const replies = await Promise.all(
        [0, 1, 2].map((index) =>
          seedComment({
            author_id: [owner, other, viewer][index],
            parent_comment_id: parent._id,
          }),
        ),
      );
      const outcomes = await Promise.all(
        [parent, ...replies].map((comment) =>
          deleteComment(comment.author_id, comment.id).then(
            () => null,
            (error) => error,
          ),
        ),
      );
      for (const outcome of outcomes) assert.equal(outcome, null);
      const comments = await Comment.find({ post_id: postId }).lean();
      assert.equal(await Comment.countDocuments({ post_id: postId }), 0);
      assert.equal((await Post.findById(postId))?.comment_count, 0);
      assert.equal(
        (await Post.findById(postId))?.comment_count,
        comments.length,
      );
      for (const reply of comments.filter((item) => item.parent_comment_id))
        assert.ok(await Comment.exists({ _id: reply.parent_comment_id }));
      for (const top of comments.filter((item) => !item.parent_comment_id)) {
        const count = await Comment.countDocuments({
          parent_comment_id: top._id,
        });
        assert.equal(top.reply_count, count);
        assert.ok(!top.is_deleted || count > 0);
      }
    }
  });
}

function defineStandaloneFailureScenarios() {
  afterEach(() => mock.restoreAll());

  it("compensates the thread count when standalone comment insertion fails", async () => {
    const post = await Post.create({ author_id: owner, content: "Post", comment_count: 1, deleted_at: null });
    const root = await Comment.create({ post_id: post._id, author_id: owner, content: "Root", reply_count: 0 });
    const failure = new Error("comment insertion failed");
    mock.method(Comment, "create", () => Promise.reject(failure) as any);
    mock.method(console, "error", () => {});

    await assert.rejects(createComment(other, post.id, { content: "Reply", parent_comment_id: root.id }), (error) => error === failure);
    assert.equal((await Comment.findById(root._id))?.reply_count, 0);
    assert.equal((await Post.findById(post._id))?.comment_count, 1);
  });

  it("removes the inserted comment and compensates the thread count when standalone post update fails", async () => {
    const post = await Post.create({ author_id: owner, content: "Post", comment_count: 1, deleted_at: null });
    const root = await Comment.create({ post_id: post._id, author_id: owner, content: "Root", reply_count: 0 });
    const failure = new Error("post counter update failed");
    const errors: unknown[][] = [];
    mock.method(Post, "findOneAndUpdate", () => Promise.reject(failure) as any);
    mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });

    await assert.rejects(createComment(other, post.id, { content: "Reply", parent_comment_id: root.id }), (error) => error === failure);
    assert.equal(await Comment.countDocuments({ post_id: post._id }), 1);
    assert.equal((await Comment.findById(root._id))?.reply_count, 0);
    assert.equal((await Post.findById(post._id))?.comment_count, 1);
    assert.equal(errors.length, 0);
  });

  it("preserves the original post error and logs a failed thread-count compensation", async () => {
    const post = await Post.create({ author_id: owner, content: "Post", comment_count: 1, deleted_at: null });
    const root = await Comment.create({ post_id: post._id, author_id: owner, content: "Root", reply_count: 0 });
    const originalFailure = new Error("original post update failure");
    const compensationFailure = new Error("reply count compensation failure");
    const errors: unknown[][] = [];
    const originalFindOneAndUpdate = Comment.findOneAndUpdate;
    let updateCalls = 0;
    mock.method(Post, "findOneAndUpdate", () => Promise.reject(originalFailure) as any);
    mock.method(Comment, "findOneAndUpdate", function (...args: any[]) {
      updateCalls++;
      if (updateCalls === 2) return {
        lean() { return this; },
        exec() { return Promise.reject(compensationFailure); },
      } as any;
      return originalFindOneAndUpdate.apply(Comment, args as any);
    });
    mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });

    await assert.rejects(createComment(other, post.id, { content: "Reply", parent_comment_id: root.id }), (error) => error === originalFailure);
    assert.equal(await Comment.countDocuments({ post_id: post._id }), 1);
    assert.equal((await Post.findById(post._id))?.comment_count, 1);
    assert.equal(errors.length, 1);
    assert.equal(errors[0][0], "[CommentCreate] Compensation failed");
    assert.equal((errors[0][1] as any).step, "decrementReplyCount");
    assert.equal((errors[0][1] as any).commentId !== null, true);
    assert.equal((errors[0][1] as any).postId, post.id);
    assert.equal((errors[0][1] as any).rootId, root.id);
  });

  it("continues likes cleanup and resolves when standalone post counter update fails", async () => {
    const post = await Post.create({ author_id: owner, content: "Post", comment_count: 1, deleted_at: null });
    const comment = await Comment.create({ post_id: post._id, author_id: owner, content: "Body" });
    const failure = new Error("counter update failed");
    const errors: unknown[][] = [];
    mock.method(Post, "updateOne", () => ({ exec: async () => { throw failure; } }) as any);
    mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });

    const result = await deleteComment(owner, comment.id);
    assert.deepEqual(result.removed_ids, [comment.id]);
    assert.equal(await Comment.findById(comment._id), null);
    assert.equal(errors.length, 1);
    assert.equal(errors[0][0], "[CommentDelete] Follow-up failed");
    assert.deepEqual(errors[0][1], {
      step: "decrementPostCommentCount",
      commentId: comment.id,
      postId: post.id,
      parentId: null,
      removedIds: [comment.id],
      error: failure,
    });
  });

  it("decrements reply and post counters before resolving a standalone like cleanup failure", async () => {
    const post = await Post.create({ author_id: owner, content: "Post", comment_count: 2, deleted_at: null });
    const parent = await Comment.create({ post_id: post._id, author_id: owner, content: "Parent", reply_count: 1 });
    const reply = await Comment.create({ post_id: post._id, author_id: owner, parent_comment_id: parent._id, content: "Reply" });
    await Like.create({ user_id: viewer, comment_id: reply._id });
    const failure = new Error("like cleanup failed");
    const errors: unknown[][] = [];
    mock.method(Like, "deleteMany", () => ({ exec: async () => { throw failure; } }) as any);
    mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });

    await deleteComment(owner, reply.id);
    assert.equal((await Comment.findById(parent._id))?.reply_count, 0);
    assert.equal((await Post.findById(post._id))?.comment_count, 1);
    assert.equal(errors.length, 1);
    assert.equal((errors[0][1] as any).step, "deleteLikesByCommentId");
    assert.equal((errors[0][1] as any).commentId, reply.id);
    assert.equal((errors[0][1] as any).postId, post.id);
  });

  it("cascades a placeholder parent and updates the count before standalone likes failures", async () => {
    const post = await Post.create({ author_id: owner, content: "Post", comment_count: 2, deleted_at: null });
    const parent = await Comment.create({ post_id: post._id, author_id: owner, content: "", is_deleted: true, reply_count: 1 });
    const reply = await Comment.create({ post_id: post._id, author_id: owner, parent_comment_id: parent._id, content: "Reply" });
    await Like.create([{ user_id: viewer, comment_id: reply._id }, { user_id: other, comment_id: parent._id }]);
    const failure = new Error("first like cleanup failed");
    const errors: unknown[][] = [];
    const originalDeleteMany = Like.deleteMany;
    let calls = 0;
    mock.method(Like, "deleteMany", function (...args: any[]) {
      calls++;
      if (calls === 1) return { exec: async () => { throw failure; } } as any;
      return originalDeleteMany.apply(Like, args as any);
    });
    mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });

    const result = await deleteComment(owner, reply.id);
    assert.deepEqual(result.removed_ids, [reply.id, parent.id]);
    assert.equal(await Comment.countDocuments({ _id: { $in: [reply._id, parent._id] } }), 0);
    assert.equal((await Post.findById(post._id))?.comment_count, 0);
    assert.equal(calls, 2);
    assert.equal(errors.length, 1);
    assert.equal((errors[0][1] as any).step, "deleteLikesByCommentId");
  });
}

function defineTransactionFailureScenarios() {
  afterEach(() => mock.restoreAll());

  it("rolls back comment insertion and reply count when transaction post update fails", async () => {
    const post = await Post.create({ author_id: owner, content: "Post", comment_count: 1, deleted_at: null });
    const root = await Comment.create({ post_id: post._id, author_id: owner, content: "Root", reply_count: 0 });
    const failure = new Error("transaction post update failed");
    mock.method(Post, "findOneAndUpdate", () => {
      const pending = Promise.reject(failure);
      (pending as any).session = () => pending;
      return pending as any;
    });
    mock.method(console, "error", () => {});

    await assert.rejects(createComment(other, post.id, { content: "Reply", parent_comment_id: root.id }), (error) => error === failure);
    assert.equal(await Comment.countDocuments({ post_id: post._id }), 1);
    assert.equal((await Comment.findById(root._id))?.reply_count, 0);
    assert.equal((await Post.findById(post._id))?.comment_count, 1);
  });

  it("rolls back a reply deletion when the transaction post counter update fails", async () => {
    const post = await Post.create({ author_id: owner, content: "Post", comment_count: 2, deleted_at: null });
    const parent = await Comment.create({ post_id: post._id, author_id: owner, content: "Parent", reply_count: 1 });
    const reply = await Comment.create({ post_id: post._id, author_id: owner, parent_comment_id: parent._id, content: "Reply" });
    await Like.create({ user_id: viewer, comment_id: reply._id });
    const failure = new Error("transaction counter update failed");
    mock.method(Post, "updateOne", () => ({ exec: async () => { throw failure; } }) as any);

    await assert.rejects(deleteComment(owner, reply.id), (error) => error === failure);
    assert.ok(await Comment.findById(reply._id));
    assert.equal(await Like.countDocuments({ comment_id: reply._id }), 1);
    assert.equal((await Comment.findById(parent._id))?.reply_count, 1);
    assert.equal((await Post.findById(post._id))?.comment_count, 2);
  });

  it("rolls back a reply and placeholder cascade when transaction likes cleanup fails", async () => {
    const post = await Post.create({ author_id: owner, content: "Post", comment_count: 2, deleted_at: null });
    const parent = await Comment.create({ post_id: post._id, author_id: owner, content: "", is_deleted: true, reply_count: 1 });
    const reply = await Comment.create({ post_id: post._id, author_id: owner, parent_comment_id: parent._id, content: "Reply" });
    await Like.create([{ user_id: viewer, comment_id: reply._id }, { user_id: other, comment_id: parent._id }]);
    const failure = new Error("transaction like cleanup failed");
    mock.method(Like, "deleteMany", () => ({ exec: async () => { throw failure; } }) as any);

    await assert.rejects(deleteComment(owner, reply.id), (error) => error === failure);
    assert.ok(await Comment.findById(reply._id));
    assert.ok(await Comment.findById(parent._id));
    assert.equal(await Like.countDocuments({ comment_id: reply._id }), 1);
    assert.equal(await Like.countDocuments({ comment_id: parent._id }), 1);
    assert.equal((await Comment.findById(parent._id))?.reply_count, 1);
    assert.equal((await Post.findById(post._id))?.comment_count, 2);
  });
}

describe("feed comment service with MongoDB standalone fallback", () => {
  let server: MongoMemoryServer;
  before(async () => {
    installPrismaStub();
    server = await MongoMemoryServer.create({
      binary: {
        downloadDir: join(process.cwd(), ".cache", "mongodb-binaries"),
      },
      instance: { ip: "127.0.0.1" },
    });
    await mongoose.connect(server.getUri(), {
      dbName: "unilink-feed-comment-service-standalone",
    });
    await Promise.all([Like.init(), Post.init(), Comment.init()]);
  });
  beforeEach(async () => {
    await Promise.all([
      Like.deleteMany({}),
      Post.deleteMany({}),
      Comment.deleteMany({}),
    ]);
  });
  after(async () => {
    restorePrismaStub();
    await mongoose.disconnect();
    await server?.stop();
  });
  defineScenarios();
  defineStandaloneFailureScenarios();
});

describe("feed comment service with MongoDB transactions", () => {
  let server: MongoMemoryReplSet;
  before(async () => {
    installPrismaStub();
    server = await MongoMemoryReplSet.create({
      binary: {
        downloadDir: join(process.cwd(), ".cache", "mongodb-binaries"),
      },
      replSet: { count: 1 },
    });
    await mongoose.connect(server.getUri(), {
      dbName: "unilink-feed-comment-service-replset",
    });
    await Promise.all([Like.init(), Post.init(), Comment.init()]);
    assert.equal(isTransactionSupported(), true);
  });
  beforeEach(async () => {
    await Promise.all([
      Like.deleteMany({}),
      Post.deleteMany({}),
      Comment.deleteMany({}),
    ]);
  });
  after(async () => {
    restorePrismaStub();
    await mongoose.disconnect();
    await server?.stop();
  });
  defineScenarios();
  defineTransactionFailureScenarios();
});
