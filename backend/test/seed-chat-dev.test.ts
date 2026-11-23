import assert from "node:assert/strict";
import test from "node:test";
import {
  chatSeedConnections,
  chatSeedMatrix,
  chatSeedUsers,
  getSeedBlockReason,
} from "../scripts/seed-chat-dev.config.js";

test("chat development seed refuses production", () => {
  assert.match(
    getSeedBlockReason({ nodeEnv: "production", databaseUrl: "postgresql://localhost/db" }) ?? "",
    /NODE_ENV is "production"/,
  );
});

test("chat development seed refuses a remote-looking database URL", () => {
  assert.match(
    getSeedBlockReason({ nodeEnv: "development", databaseUrl: "postgresql://db.example.com/app" }) ?? "",
    /does not look local\/dev\/test/,
  );
});

test("chat development seed allows localhost", () => {
  assert.equal(
    getSeedBlockReason({ nodeEnv: "development", databaseUrl: "postgresql://localhost:5432/app" }),
    null,
  );
});

test("chat development seed user set and connection matrix match the setup table", () => {
  assert.deepEqual(chatSeedUsers.map(({ key, email }) => [key, email]), [
    ["A", "chat.a@unilink.test"],
    ["B", "chat.b@unilink.test"],
    ["C", "chat.c@unilink.test"],
    ["D", "chat.d@unilink.test"],
  ]);
  assert.deepEqual(
    chatSeedConnections.map(({ requester, receiver, status, canChat }) => [requester, receiver, status, canChat]),
    [
      ["A", "B", "accepted", true],
      ["A", "C", "pending", false],
      ["A", "D", "removed", false],
      ["B", "C", "accepted", true],
    ],
  );
  assert.deepEqual(
    chatSeedMatrix.map(({ pair, status, canChat }) => [pair, status, canChat]),
    [
      ["A-B", "accepted", true],
      ["A-C", "pending", false],
      ["A-D", "removed", false],
      ["B-C", "accepted", true],
      ["B-D", "none", false],
      ["C-D", "none", false],
    ],
  );
});
