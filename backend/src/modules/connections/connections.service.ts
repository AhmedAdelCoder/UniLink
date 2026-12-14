import { Prisma, type ConnectionStatus } from "@prisma/client";
import prisma from "../../config/postgres.js";
import { AppError } from "../../utils/AppError.js";

const publicUser = {
  id: true,
  fullName: true,
  photoUrl: true,
  role: true,
} as const;
const isUnique = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === "P2002";
const ensureUser = async (id: string) => {
  const user = await prisma.user.findFirst({
    where: { id, deletedAt: null },
    select: { id: true },
  });
  if (!user) throw new AppError("User not found", 404);
};
const rejectSelf = (a: string, b: string) => {
  if (a === b) throw new AppError("You cannot connect with yourself", 400);
};

export const sendRequest = async (requesterId: string, receiverId: string) => {
  rejectSelf(requesterId, receiverId);
  await ensureUser(receiverId);
  const pair = await prisma.connection.findFirst({
    where: {
      OR: [
        { requesterId, receiverId },
        { requesterId: receiverId, receiverId: requesterId },
      ],
    },
  });
  if (pair?.status === "accepted")
    throw new AppError("Users are already connected", 409);
  if (pair?.status === "pending") {
    if (pair.requesterId === receiverId)
      throw new AppError(
        "This user already sent you a request; accept it instead",
        409,
      );
    throw new AppError("A connection request is already pending", 409);
  }
  try {
    return await prisma.connection.create({
      data: { requesterId, receiverId },
      select: {
        id: true,
        requesterId: true,
        receiverId: true,
        status: true,
        createdAt: true,
      },
    });
  } catch (error) {
    if (isUnique(error))
      throw new AppError("A connection request already exists", 409);
    throw error;
  }
};

const respond = async (
  userId: string,
  id: string,
  status: Extract<ConnectionStatus, "accepted" | "rejected">,
) => {
  const request = await prisma.connection.findUnique({ where: { id } });
  if (!request) throw new AppError("Connection request not found", 404);
  if (request.receiverId !== userId)
    throw new AppError("Only the receiver can respond", 403);
  if (request.status !== "pending")
    throw new AppError("Only pending requests can be changed", 409);
  try {
    const result = await prisma.$transaction(async (tx) =>
      tx.connection.updateMany({
        where: { id, receiverId: userId, status: "pending" },
        data: { status, respondedAt: new Date() },
      }),
    );
    if (!result.count)
      throw new AppError("Connection request is no longer pending", 409);
    return { id, status };
  } catch (error) {
    if (isUnique(error))
      throw new AppError("These users already have an active connection", 409);
    throw error;
  }
};
export const acceptRequest = (userId: string, id: string) =>
  respond(userId, id, "accepted");
export const rejectRequest = (userId: string, id: string) =>
  respond(userId, id, "rejected");

export const cancelRequest = async (userId: string, id: string) => {
  const request = await prisma.connection.findUnique({ where: { id } });
  if (!request) throw new AppError("Connection request not found", 404);
  if (request.requesterId !== userId)
    throw new AppError("Only the requester can cancel", 403);
  if (request.status !== "pending")
    throw new AppError("Only pending requests can be cancelled", 409);
  const result = await prisma.connection.deleteMany({
    where: { id, requesterId: userId, status: "pending" },
  });
  if (!result.count)
    throw new AppError("Connection request is no longer pending", 409);
};
export const removeConnection = async (userId: string, userIdOther: string) => {
  rejectSelf(userId, userIdOther);
  await ensureUser(userIdOther);
  const result = await prisma.$transaction(async (tx) =>
    tx.connection.deleteMany({
      where: {
        status: "accepted",
        OR: [
          { requesterId: userId, receiverId: userIdOther },
          { requesterId: userIdOther, receiverId: userId },
        ],
      },
    }),
  );
  if (!result.count) throw new AppError("Connection not found", 404);
};

const page = async (
  where: Prisma.ConnectionWhereInput,
  side: "requester" | "receiver" | "other",
  userId: string,
  limit: number,
  cursor?: string,
) => {
  const cursorRow = cursor
    ? await prisma.connection.findUnique({
        where: { id: cursor },
        select: { id: true, createdAt: true },
      })
    : null;
  if (cursor && !cursorRow) throw new AppError("Invalid cursor", 400);
  const rows = await prisma.connection.findMany({
    where: {
      ...where,
      ...(cursorRow
        ? {
            AND: [
              {
                OR: [
                  { createdAt: { lt: cursorRow.createdAt } },
                  { createdAt: cursorRow.createdAt, id: { lt: cursorRow.id } },
                ],
              },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: {
      id: true,
      requesterId: true,
      receiverId: true,
      createdAt: true,
      requester: { select: publicUser },
      receiver: { select: publicUser },
    },
  });
  const hasMore = rows.length > limit;
  const items = rows
    .slice(0, limit)
    .map(({ requesterId, receiverId, requester, receiver, ...row }) => ({
      ...row,
      user:
        side === "requester"
          ? receiver
          : side === "receiver"
            ? requester
            : requesterId === userId
              ? receiver
              : requester,
    }));
  return {
    items,
    nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null,
    hasMore,
  };
};
export const listConnections = (
  userId: string,
  limit: number,
  cursor?: string,
) =>
  page(
    {
      status: "accepted",
      OR: [{ requesterId: userId }, { receiverId: userId }],
    },
    "other",
    userId,
    limit,
    cursor,
  );
export const listRequests = (
  userId: string,
  direction: "received" | "sent",
  limit: number,
  cursor?: string,
) =>
  page(
    {
      status: "pending",
      ...(direction === "received"
        ? { receiverId: userId }
        : { requesterId: userId }),
    },
    direction === "received" ? "receiver" : "requester",
    userId,
    limit,
    cursor,
  );

export type ConnectionState =
  | "NONE"
  | "PENDING_SENT"
  | "PENDING_RECEIVED"
  | "CONNECTED";

export type ConnectionPairStatus = Pick<
  Prisma.ConnectionGetPayload<{}>,
  "requesterId" | "receiverId" | "status"
>;

export const resolveConnectionStatus = (
  userId: string,
  row: ConnectionPairStatus | null,
): ConnectionState => {
  if (!row || (row.status !== "pending" && row.status !== "accepted")) {
    return "NONE";
  }
  if (row.status === "accepted") return "CONNECTED";
  return row.requesterId === userId ? "PENDING_SENT" : "PENDING_RECEIVED";
};

export const connectionStatus = async (userId: string, otherId: string) => {
  await ensureUser(otherId);
  if (userId === otherId) return { status: "NONE" as const };
  const row = await prisma.connection.findFirst({
    where: {
      OR: [
        { requesterId: userId, receiverId: otherId },
        { requesterId: otherId, receiverId: userId },
      ],
    },
  });
  return { status: resolveConnectionStatus(userId, row) };
};
export const connectionCount = async (userId: string) => ({
  count: await prisma.connection.count({
    where: {
      status: "accepted",
      OR: [{ requesterId: userId }, { receiverId: userId }],
    },
  }),
});

export const followUser = async (followerId: string, followingId: string) => {
  if (followerId === followingId)
    throw new AppError("You cannot follow yourself", 400);
  await ensureUser(followingId);
  try {
    await prisma.follow.create({ data: { followerId, followingId } });
  } catch (error) {
    if (!isUnique(error)) throw error;
  }
  return { isFollowing: true };
};
export const unfollowUser = async (followerId: string, followingId: string) => {
  await ensureUser(followingId);
  await prisma.follow.deleteMany({ where: { followerId, followingId } });
  return { isFollowing: false };
};
export const followStatus = async (userId: string, otherId: string) => {
  await ensureUser(otherId);
  const [isFollowing, isFollowedBy] = await Promise.all([
    prisma.follow.count({
      where: { followerId: userId, followingId: otherId },
    }),
    prisma.follow.count({
      where: { followerId: otherId, followingId: userId },
    }),
  ]);
  return { isFollowing: isFollowing > 0, isFollowedBy: isFollowedBy > 0 };
};
export const followCounts = async (userId: string) => {
  const [followersCount, followingCount] = await Promise.all([
    prisma.follow.count({ where: { followingId: userId } }),
    prisma.follow.count({ where: { followerId: userId } }),
  ]);
  return { followersCount, followingCount };
};
export const followList = async (
  userId: string,
  direction: "followers" | "following",
  limit: number,
  cursor?: string,
) => {
  await ensureUser(userId);
  const where =
    direction === "followers"
      ? { followingId: userId }
      : { followerId: userId };
  const cursorRow = cursor
    ? await prisma.follow.findUnique({
        where: { id: cursor },
        select: { id: true, createdAt: true },
      })
    : null;
  if (cursor && !cursorRow) throw new AppError("Invalid cursor", 400);
  const rows = await prisma.follow.findMany({
    where: {
      ...where,
      ...(cursorRow
        ? {
            OR: [
              { createdAt: { lt: cursorRow.createdAt } },
              { createdAt: cursorRow.createdAt, id: { lt: cursorRow.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: {
      id: true,
      createdAt: true,
      follower: { select: publicUser },
      following: { select: publicUser },
    },
  });
  const hasMore = rows.length > limit;
  const items = rows
    .slice(0, limit)
    .map(({ follower, following, ...row }) => ({
      ...row,
      user: direction === "followers" ? follower : following,
    }));
  return {
    items,
    nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null,
    hasMore,
    ...(await followCounts(userId)),
  };
};
