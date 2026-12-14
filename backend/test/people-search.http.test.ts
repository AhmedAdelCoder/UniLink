import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createServer, type Server } from "node:http";
import { Role } from "@prisma/client";
import prisma from "../src/config/postgres.js";
import app from "../src/app.js";
import { generateAccessToken } from "../src/utils/jwt.js";

const VIEWER = "11111111-1111-4111-8111-111111111111";
const RESULT = "22222222-2222-4222-8222-222222222222";

describe("People search HTTP API", () => {
  let server: Server;
  let origin: string;
  const originals = {
    userFindUnique: prisma.user.findUnique,
    userFindMany: prisma.user.findMany,
    connectionFindMany: prisma.connection.findMany,
  };

  before(async () => {
    (prisma.user as unknown as Record<string, (args: unknown) => Promise<unknown>>).findUnique = async () => ({
      id: VIEWER,
      deletedAt: null,
      role: Role.student,
    });
    (prisma.user as unknown as Record<string, (args: unknown) => Promise<unknown>>).findMany = async () => [{
      id: RESULT,
      fullName: "Alex Example",
      photoUrl: null,
      role: Role.recruiter,
      bio: "Hiring software engineers",
      companyName: "Example Co",
      companyLogoUrl: null,
    }];
    (prisma.connection as unknown as Record<string, (args: unknown) => Promise<unknown>>).findMany = async () => [];
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    origin = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    (prisma.user as unknown as Record<string, unknown>).findUnique = originals.userFindUnique;
    (prisma.user as unknown as Record<string, unknown>).findMany = originals.userFindMany;
    (prisma.connection as unknown as Record<string, unknown>).findMany = originals.connectionFindMany;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  const call = async (path: string, authenticated = true) => {
    const headers: Record<string, string> = {};
    if (authenticated) {
      headers.authorization = `Bearer ${generateAccessToken({ userId: VIEWER, role: Role.student })}`;
    }
    const response = await fetch(`${origin}${path}`, { headers });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };

  it("requires authentication and validates search query and role", async () => {
    assert.equal((await call("/api/v1/people/search?q=alex", false)).status, 401);
    assert.equal((await call("/api/v1/people/search")).status, 400);
    assert.equal((await call("/api/v1/people/search?q=a&role=admin")).status, 400);
  });

  it("returns safe user summaries and connection status in the standard page envelope", async () => {
    const response = await call("/api/v1/people/search?q=alex&limit=10");
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      success: true,
      data: {
        items: [{
          id: RESULT,
          fullName: "Alex Example",
          photoUrl: null,
          role: Role.recruiter,
          bio: "Hiring software engineers",
          companyName: "Example Co",
          companyLogoUrl: null,
          connectionStatus: "NONE",
        }],
        nextCursor: null,
        hasMore: false,
      },
    });
    const serialized = JSON.stringify(response.body);
    assert.equal(serialized.includes("email"), false);
    assert.equal(serialized.includes("passwordHash"), false);
  });
});
