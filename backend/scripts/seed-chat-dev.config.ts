export const DEVELOPMENT_PASSWORD = "ChatDev123!";

export const chatSeedUsers = [
  { key: "A", email: "chat.a@unilink.test", fullName: "Chat Test A" },
  { key: "B", email: "chat.b@unilink.test", fullName: "Chat Test B" },
  { key: "C", email: "chat.c@unilink.test", fullName: "Chat Test C" },
  { key: "D", email: "chat.d@unilink.test", fullName: "Chat Test D" },
] as const;

export const chatSeedConnections = [
  { requester: "A", receiver: "B", status: "accepted", canChat: true },
  { requester: "A", receiver: "C", status: "pending", canChat: false },
  { requester: "A", receiver: "D", status: "removed", canChat: false },
  { requester: "B", receiver: "C", status: "accepted", canChat: true },
] as const;

export const chatSeedMatrix = [
  { pair: "A-B", status: "accepted", canChat: true },
  { pair: "A-C", status: "pending", canChat: false },
  { pair: "A-D", status: "removed", canChat: false },
  { pair: "B-C", status: "accepted", canChat: true },
  { pair: "B-D", status: "none", canChat: false },
  { pair: "C-D", status: "none", canChat: false },
] as const;

export interface SeedEnvironment {
  nodeEnv?: string;
  databaseUrl?: string;
}

/** Returns the reason the development seed must refuse to run, or null if allowed. */
export function getSeedBlockReason({ nodeEnv, databaseUrl }: SeedEnvironment): string | null {
  if (nodeEnv?.toLowerCase() === "production") {
    return 'blocked because NODE_ENV is "production"';
  }

  if (!databaseUrl) return "blocked because DATABASE_URL is missing";

  let hostname: string;
  try {
    hostname = new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    return "blocked because DATABASE_URL is not a valid URL";
  }

  const localHosts = new Set(["localhost", "127.0.0.1", "host.docker.internal"]);
  if (localHosts.has(hostname) || hostname.includes("dev") || hostname.includes("test")) {
    return null;
  }

  return `blocked because DATABASE_URL host "${hostname}" does not look local/dev/test`;
}
