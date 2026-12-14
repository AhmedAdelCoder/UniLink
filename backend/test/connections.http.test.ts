import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createServer, type Server } from "node:http";
import prisma from "../src/config/postgres.js";
import app from "../src/app.js";
import { generateAccessToken } from "../src/utils/jwt.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
describe("connections and follow HTTP API", () => {
  let server: Server;
  let origin: string;
  const originals = {
    userFindUnique: prisma.user.findUnique,
    userFindFirst: prisma.user.findFirst,
    connectionFindFirst: prisma.connection.findFirst,
    connectionCreate: prisma.connection.create,
    followCreate: prisma.follow.create,
  };
  before(async () => {
    (prisma.user as unknown as Record<string, (args: unknown) => Promise<unknown>>).findUnique = async (args) => {
      const id = (args as { where: { id: string } }).where.id;
      return { id, deletedAt: null, role: "student" };
    };
    (prisma.user as unknown as Record<string, (args: unknown) => Promise<unknown>>).findFirst = async (args) => {
      const id = (args as { where: { id: string } }).where.id;
      return id === A || id === B ? { id } : null;
    };
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).findFirst = async () => null;
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).create = async (args) => ({ id: "request-1", status: "pending", ...(args as { data: object }).data, createdAt: new Date(0) });
    (prisma.follow as unknown as Record<string, (args: unknown) => Promise<unknown>>).create = async (args) => (args as { data: object }).data;
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    origin = `http://127.0.0.1:${address.port}`;
  });
  after(async () => {
    (prisma.user as unknown as Record<string, unknown>).findUnique = originals.userFindUnique;
    (prisma.user as unknown as Record<string, unknown>).findFirst = originals.userFindFirst;
    (prisma.connection as unknown as Record<string, unknown>).findFirst = originals.connectionFindFirst;
    (prisma.connection as unknown as Record<string, unknown>).create = originals.connectionCreate;
    (prisma.follow as unknown as Record<string, unknown>).create = originals.followCreate;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const call = async (path: string, options: { method?: string; user?: string; auth?: boolean; body?: unknown } = {}) => {
    const headers: Record<string, string> = {};
    if (options.auth !== false) headers.authorization = `Bearer ${generateAccessToken({ userId: options.user ?? A, role: "student" })}`;
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${origin}/api/v1${path}`, { method: options.method ?? "GET", headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  it("requires auth, validates payloads, and sends a request without private user fields", async () => {
    assert.equal((await call("/connections/requests", { auth: false, method: "POST", body: { receiverId: B } })).status, 401);
    assert.equal((await call("/connections/requests", { method: "POST", body: { receiverId: "bad-id" } })).status, 400);
    const response = await call("/connections/requests", { method: "POST", body: { receiverId: B } });
    assert.equal(response.status, 201);
    assert.equal(JSON.stringify(response.body).includes("email"), false);
    assert.equal(JSON.stringify(response.body).includes("passwordHash"), false);
  });
  it("rejects malformed route IDs and handles follow requests without a connection", async () => {
    assert.equal((await call("/follow/not-a-uuid", { method: "POST" })).status, 400);
    assert.equal((await call(`/follow/${B}`, { method: "POST" })).status, 200);
  });
});
