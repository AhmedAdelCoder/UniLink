import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { ConnectionStatus, Role } from "@prisma/client";
import prisma from "../src/config/postgres.js";
import { searchPeople } from "../src/modules/people/people.service.js";
import { AppError } from "../src/utils/AppError.js";

const VIEWER = "11111111-1111-4111-8111-111111111111";
const STUDENT = "22222222-2222-4222-8222-222222222222";
const RECRUITER = "33333333-3333-4333-8333-333333333333";
const REQUEST_SENT = "44444444-4444-4444-8444-444444444444";
const REQUEST_RECEIVED = "55555555-5555-4555-8555-555555555555";
type UserRow = {
  id: string;
  fullName: string;
  photoUrl: string | null;
  role: Role;
  bio: string | null;
  companyName: string | null;
  companyLogoUrl: string | null;
};

describe("People search service", () => {
  const originalFindFirst = prisma.user.findFirst;
  const originalFindMany = prisma.user.findMany;
  const originalConnectionFindMany = prisma.connection.findMany;
  let users: UserRow[];
  let relations: Array<{
    requesterId: string;
    receiverId: string;
    status: ConnectionStatus;
  }>;
  let userQueries: unknown[];
  let connectionQueries: unknown[];
  let cursorExists = true;

  before(() => {
    (prisma.user as unknown as Record<string, (args: unknown) => Promise<unknown>>).findFirst = async (args) => {
      userQueries.push(args);
      return cursorExists ? { id: (args as { where: { AND: Array<{ id: string }> } }).where.AND[1].id } : null;
    };
    (prisma.user as unknown as Record<string, (args: unknown) => Promise<unknown>>).findMany = async (args) => {
      userQueries.push(args);
      return users;
    };
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).findMany = async (args) => {
      connectionQueries.push(args);
      return relations;
    };
  });
  after(() => {
    (prisma.user as unknown as Record<string, unknown>).findFirst = originalFindFirst;
    (prisma.user as unknown as Record<string, unknown>).findMany = originalFindMany;
    (prisma.connection as unknown as Record<string, unknown>).findMany = originalConnectionFindMany;
  });
  beforeEach(() => {
    userQueries = [];
    connectionQueries = [];
    cursorExists = true;
    users = [
      { id: STUDENT, fullName: "Alex Ahmed", photoUrl: null, role: Role.student, bio: "CS student", companyName: null, companyLogoUrl: null },
      { id: RECRUITER, fullName: "Alex Rivera", photoUrl: "https://img.example/alex.jpg", role: Role.recruiter, bio: null, companyName: "UniLink", companyLogoUrl: null },
    ];
    relations = [
      { requesterId: VIEWER, receiverId: STUDENT, status: ConnectionStatus.pending },
      { requesterId: RECRUITER, receiverId: VIEWER, status: ConnectionStatus.pending },
    ];
  });

  it("searches partial full names case-insensitively and excludes the viewer", async () => {
    const result = await searchPeople(VIEWER, { q: "alex", limit: 20 });
    const query = userQueries[0] as { where: { id: { not: string }; fullName: { contains: string; mode: string } }; select: Record<string, boolean> };
    assert.equal(query.where.id.not, VIEWER);
    assert.deepEqual(query.where.fullName, { contains: "alex", mode: "insensitive" });
    assert.equal(query.select.email, undefined);
    assert.equal(result.items.length, 2);
  });

  it("returns student and recruiter summaries with existing batched connection states", async () => {
    const result = await searchPeople(VIEWER, { q: "Alex", limit: 20 });
    assert.deepEqual(result.items.map((item) => item.connectionStatus), ["PENDING_SENT", "PENDING_RECEIVED"]);
    assert.equal(result.items[0].bio, "CS student");
    assert.equal(result.items[1].companyName, "UniLink");
    assert.equal(connectionQueries.length, 1);
    assert.equal(userQueries.filter((query) => (query as { where?: unknown }).where).length, 1);
  });

  it("returns CONNECTED and NONE using a single query for all result statuses", async () => {
    relations = [{ requesterId: VIEWER, receiverId: STUDENT, status: ConnectionStatus.accepted }];
    const result = await searchPeople(VIEWER, { q: "Alex", limit: 20 });
    assert.deepEqual(result.items.map((item) => item.connectionStatus), ["CONNECTED", "NONE"]);
    assert.equal(connectionQueries.length, 1);
  });

  it("supports role filtering and stable cursor pagination", async () => {
    users = [users[1]];
    const result = await searchPeople(VIEWER, {
      q: "Alex",
      role: Role.recruiter,
      limit: 1,
      cursor: STUDENT,
    });
    const query = userQueries[1] as { where: { role: Role }; orderBy: unknown[]; cursor: { id: string }; skip: number; take: number };
    assert.equal(query.where.role, Role.recruiter);
    assert.deepEqual(query.orderBy, [{ fullName: "asc" }, { id: "asc" }]);
    assert.deepEqual(query.cursor, { id: STUDENT });
    assert.equal(query.skip, 1);
    assert.equal(query.take, 2);
    assert.equal(result.hasMore, false);
    assert.equal(result.nextCursor, null);
  });

  it("rejects a cursor outside the current search result set", async () => {
    cursorExists = false;
    await assert.rejects(
      searchPeople(VIEWER, { q: "Alex", limit: 20, cursor: STUDENT }),
      (error: unknown) => error instanceof AppError && error.statusCode === 400,
    );
    assert.equal(userQueries.length, 1);
    assert.equal(connectionQueries.length, 0);
  });
});
