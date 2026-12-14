import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { Prisma } from "@prisma/client";
import prisma from "../src/config/postgres.js";
import {
  acceptRequest, cancelRequest, connectionStatus, followStatus, followUser,
  listConnections, rejectRequest, sendRequest,
} from "../src/modules/connections/connections.service.js";
import { AppError } from "../src/utils/AppError.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
type Connection = { id: string; requesterId: string; receiverId: string; status: "pending" | "accepted" | "rejected" | "removed"; createdAt: Date };

describe("Connections and follows service rules", () => {
  const originals = {
    userFindFirst: prisma.user.findFirst,
    connectionFindFirst: prisma.connection.findFirst,
    connectionFindUnique: prisma.connection.findUnique,
    connectionCreate: prisma.connection.create,
    connectionUpdateMany: prisma.connection.updateMany,
    connectionDelete: prisma.connection.delete,
    connectionDeleteMany: prisma.connection.deleteMany,
    connectionFindMany: prisma.connection.findMany,
    followCreate: prisma.follow.create,
    followCount: prisma.follow.count,
    transaction: prisma.$transaction,
  };
  let rows: Connection[];
  let follows: Array<{ followerId: string; followingId: string }>;
  let people: Set<string>;
  before(() => {
    (prisma.user as unknown as { findFirst: (args: unknown) => Promise<unknown> }).findFirst = async (args) => {
      const id = (args as { where: { id: string } }).where.id;
      return people.has(id) ? { id } : null;
    };
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).findFirst = async (args) => {
      const where = (args as { where: { OR?: Array<{ requesterId: string; receiverId: string }> } }).where;
      return rows.find((r) => where.OR?.some((pair) => r.requesterId === pair.requesterId && r.receiverId === pair.receiverId)) ?? null;
    };
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).findUnique = async (args) => {
      const id = (args as { where: { id: string } }).where.id;
      return rows.find((r) => r.id === id) ?? null;
    };
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).create = async (args) => {
      const data = (args as { data: { requesterId: string; receiverId: string } }).data;
      if (rows.some((r) => r.status !== "rejected" && r.status !== "removed" && (r.requesterId === data.requesterId && r.receiverId === data.receiverId || r.requesterId === data.receiverId && r.receiverId === data.requesterId))) {
        throw new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" });
      }
      const row: Connection = { id: `request-${rows.length}`, ...data, status: "pending", createdAt: new Date() };
      rows.push(row);
      return row;
    };
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).updateMany = async (args) => {
      const query = args as { where: { id: string; status: string }; data: { status: Connection["status"] } };
      const row = rows.find((r) => r.id === query.where.id && r.status === query.where.status);
      if (!row) return { count: 0 };
      row.status = query.data.status;
      return { count: 1 };
    };
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).delete = async (args) => {
      const id = (args as { where: { id: string } }).where.id;
      rows = rows.filter((r) => r.id !== id);
      return {};
    };
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).deleteMany = async (args) => {
      const where = (args as { where: { id?: string; requesterId?: string; status?: Connection["status"] } }).where;
      const beforeCount = rows.length;
      rows = rows.filter((r) => !(r.id === where.id && r.requesterId === where.requesterId && r.status === where.status));
      return { count: beforeCount - rows.length };
    };
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).findMany = async () => [];
    (prisma.follow as unknown as Record<string, (args: unknown) => Promise<unknown>>).create = async (args) => {
      const data = (args as { data: { followerId: string; followingId: string } }).data;
      if (follows.some((f) => f.followerId === data.followerId && f.followingId === data.followingId)) {
        throw new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" });
      }
      follows.push(data);
      return data;
    };
    (prisma.follow as unknown as Record<string, (args: unknown) => Promise<unknown>>).count = async (args) => {
      const where = (args as { where: { followerId?: string; followingId?: string } }).where;
      return follows.filter((f) => (!where.followerId || f.followerId === where.followerId) && (!where.followingId || f.followingId === where.followingId)).length;
    };
    (prisma as unknown as Record<string, (callback: (tx: typeof prisma) => Promise<unknown>) => Promise<unknown>>).$transaction = (callback) => callback(prisma);
  });
  after(() => {
    (prisma.user as unknown as { findFirst: typeof originals.userFindFirst }).findFirst = originals.userFindFirst;
    const connection = prisma.connection as unknown as Record<string, unknown>;
    connection.findFirst = originals.connectionFindFirst;
    connection.findUnique = originals.connectionFindUnique;
    connection.create = originals.connectionCreate;
    connection.updateMany = originals.connectionUpdateMany;
    connection.delete = originals.connectionDelete;
    connection.deleteMany = originals.connectionDeleteMany;
    connection.findMany = originals.connectionFindMany;
    const follow = prisma.follow as unknown as Record<string, unknown>;
    follow.create = originals.followCreate;
    follow.count = originals.followCount;
    (prisma as unknown as Record<string, unknown>).$transaction = originals.transaction;
  });
  beforeEach(() => { rows = []; follows = []; people = new Set([A, B, C]); });

  it("rejects self requests and unknown targets", async () => {
    await assert.rejects(sendRequest(A, A), (e: unknown) => e instanceof AppError && e.statusCode === 400);
    await assert.rejects(sendRequest(A, "44444444-4444-4444-8444-444444444444"), (e: unknown) => e instanceof AppError && e.statusCode === 404);
  });
  it("sends a request, blocks duplicates and reverse pending requests", async () => {
    const request = await sendRequest(A, B);
    assert.equal(request.status, "pending");
    await assert.rejects(sendRequest(A, B), (e: unknown) => e instanceof AppError && e.statusCode === 409);
    await assert.rejects(sendRequest(B, A), (e: unknown) => e instanceof AppError && e.message.includes("accept it instead"));
    assert.deepEqual(await connectionStatus(A, B), { status: "PENDING_SENT" });
  });
  it("maps concurrent duplicate requests to one pending row and a 409", async () => {
    const outcomes = await Promise.allSettled([sendRequest(A, B), sendRequest(A, B)]);
    assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
    const rejected = outcomes.find((outcome) => outcome.status === "rejected");
    assert.ok(rejected && rejected.status === "rejected");
    assert.ok(rejected.reason instanceof AppError);
    assert.equal(rejected.reason.statusCode, 409);
    assert.equal(rows.length, 1);
  });
  it("rejects requests when users are already connected", async () => {
    rows.push({ id: "accepted", requesterId: A, receiverId: B, status: "accepted", createdAt: new Date() });
    await assert.rejects(sendRequest(A, B), (e: unknown) => e instanceof AppError && e.statusCode === 409 && e.message.includes("already connected"));
  });
  it("permits re-request after rejection and restricts response and cancellation ownership", async () => {
    rows.push({ id: "r1", requesterId: A, receiverId: B, status: "pending", createdAt: new Date() });
    await assert.rejects(acceptRequest(A, "r1"), (e: unknown) => e instanceof AppError && e.statusCode === 403);
    await assert.rejects(cancelRequest(B, "r1"), (e: unknown) => e instanceof AppError && e.statusCode === 403);
    assert.deepEqual(await rejectRequest(B, "r1"), { id: "r1", status: "rejected" });
    assert.equal((await sendRequest(A, B)).status, "pending");
  });
  it("accepts only pending requests and reports a connected state", async () => {
    rows.push({ id: "r1", requesterId: A, receiverId: B, status: "pending", createdAt: new Date() });
    assert.deepEqual(await acceptRequest(B, "r1"), { id: "r1", status: "accepted" });
    assert.deepEqual(await connectionStatus(A, B), { status: "CONNECTED" });
    await assert.rejects(rejectRequest(B, "r1"), (e: unknown) => e instanceof AppError && e.statusCode === 409);
  });
  it("cancels pending requests only by their requester", async () => {
    rows.push({ id: "r1", requesterId: A, receiverId: B, status: "pending", createdAt: new Date() });
    await cancelRequest(A, "r1");
    assert.equal(rows.length, 0);
  });
  it("follows idempotently, rejects self follows, and reports both directions", async () => {
    await assert.rejects(followUser(A, A), (e: unknown) => e instanceof AppError && e.statusCode === 400);
    await followUser(A, B);
    await followUser(A, B);
    await followUser(B, A);
    assert.deepEqual(await followStatus(A, B), { isFollowing: true, isFollowedBy: true });
  });
  it("keeps pagination scoped to the accepted connection list", async () => {
    const args: unknown[] = [];
    rows.push({ id: "55555555-5555-4555-8555-555555555555", requesterId: A, receiverId: B, status: "accepted", createdAt: new Date("2026-01-01") });
    (prisma.connection as unknown as Record<string, (query: unknown) => Promise<unknown>>).findMany = async (query) => { args.push(query); return []; };
    await listConnections(A, 2, "55555555-5555-4555-8555-555555555555");
    assert.deepEqual((args[0] as { where: { status: string; OR: unknown[]; AND: unknown[] } }).where.status, "accepted");
    assert.equal(((args[0] as { where: { OR: unknown[] } }).where.OR).length, 2);
    assert.equal(((args[0] as { where: { AND: unknown[] } }).where.AND).length, 1);
  });
});
