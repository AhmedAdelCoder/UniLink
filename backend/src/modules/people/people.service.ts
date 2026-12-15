import { ConnectionStatus, Prisma, Role } from "@prisma/client";
import prisma from "../../config/postgres.js";
import { AppError } from "../../utils/AppError.js";
import {
  resolveConnectionStatus,
  type ConnectionPairStatus,
  type ConnectionState,
} from "../connections/connections.service.js";
import type { PeopleSearchQuery } from "./people.validation.js";

const publicPersonSelect = {
  id: true,
  fullName: true,
  photoUrl: true,
  role: true,
  bio: true,
  companyName: true,
  companyLogoUrl: true,
} as const;

type Person = Prisma.UserGetPayload<{ select: typeof publicPersonSelect }>;

const ACTIVE_STATUSES = [ConnectionStatus.pending, ConnectionStatus.accepted];

// ------------------------------------------------------------
// Cursor (keyset pagination)
// ------------------------------------------------------------

type Cursor = { v: string; id: string }; // v = fullName (search) أو createdAt ISO (suggestions)

const encodeCursor = (c: Cursor) =>
  Buffer.from(JSON.stringify(c)).toString("base64url");

const decodeCursor = (raw: string): Cursor => {
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof c?.v !== "string" || typeof c?.id !== "string") throw new Error();
    return c;
  } catch {
    throw new AppError("Invalid cursor", 400);
  }
};

// شرط "اللي بعد الـ cursor" حسب نوع الترتيب
const cursorWhere = (isSearch: boolean, c: Cursor): Prisma.UserWhereInput => {
  if (isSearch) {
    // ORDER BY fullName ASC, id ASC
    return {
      OR: [{ fullName: { gt: c.v } }, { fullName: c.v, id: { gt: c.id } }],
    };
  }
  // ORDER BY createdAt DESC, id DESC
  const t = new Date(c.v);
  if (Number.isNaN(t.getTime())) throw new AppError("Invalid cursor", 400);
  return {
    OR: [{ createdAt: { lt: t } }, { createdAt: t, id: { lt: c.id } }],
  };
};

// ------------------------------------------------------------
// Where builder
// ------------------------------------------------------------

const buildWhere = (
  viewerId: string,
  q?: string,
  role?: Role,
): Prisma.UserWhereInput => {
  const base: Prisma.UserWhereInput = {
    deletedAt: null,
    id: { not: viewerId },
    ...(role ? { role } : {}),
  };

  // Search mode
  if (q) {
    return { ...base, fullName: { contains: q, mode: "insensitive" } };
  }

  // Suggestions mode: استبعد اللي متصل بيهم أو بينكم request
  return {
    ...base,
    NOT: {
      OR: [
        {
          connectionsRequested: {
            some: { receiverId: viewerId, status: { in: ACTIVE_STATUSES } },
          },
        },
        {
          connectionsReceived: {
            some: { requesterId: viewerId, status: { in: ACTIVE_STATUSES } },
          },
        },
      ],
    },
  };
};

// ------------------------------------------------------------
// Connection statuses
// ------------------------------------------------------------

const getConnectionStatuses = async (
  viewerId: string,
  people: Pick<Person, "id">[],
): Promise<Map<string, ConnectionState>> => {
  const personIds = people.map((person) => person.id);
  const relationsByPerson = new Map<string, ConnectionPairStatus>();
  if (personIds.length === 0) return new Map();

  const relations = await prisma.connection.findMany({
    where: {
      status: { in: ACTIVE_STATUSES },
      OR: [
        { requesterId: viewerId, receiverId: { in: personIds } },
        { receiverId: viewerId, requesterId: { in: personIds } },
      ],
    },
    select: { requesterId: true, receiverId: true, status: true },
  });

  for (const relation of relations) {
    const otherUserId =
      relation.requesterId === viewerId
        ? relation.receiverId
        : relation.requesterId;
    relationsByPerson.set(otherUserId, relation);
  }

  return new Map(
    personIds.map((id) => [
      id,
      resolveConnectionStatus(viewerId, relationsByPerson.get(id) ?? null),
    ]),
  );
};

// ------------------------------------------------------------
// Main
// ------------------------------------------------------------

export const searchPeople = async (
  viewerId: string,
  query: PeopleSearchQuery,
) => {
  const isSearch = Boolean(query.q);
  const baseWhere = buildWhere(viewerId, query.q, query.role);

  const where: Prisma.UserWhereInput = query.cursor
    ? { AND: [baseWhere, cursorWhere(isSearch, decodeCursor(query.cursor))] }
    : baseWhere;

  const orderBy: Prisma.UserOrderByWithRelationInput[] = isSearch
    ? [{ fullName: "asc" }, { id: "asc" }]
    : [{ createdAt: "desc" }, { id: "desc" }];

  const rows = await prisma.user.findMany({
    where,
    orderBy,
    take: query.limit + 1,
    select: { ...publicPersonSelect, createdAt: true },
  });

  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const last = page.at(-1);

  const nextCursor =
    hasMore && last
      ? encodeCursor({
          v: isSearch ? last.fullName : last.createdAt.toISOString(),
          id: last.id,
        })
      : null;

  const connectionStatuses = await getConnectionStatuses(viewerId, page);

  return {
    mode: isSearch ? ("search" as const) : ("suggestions" as const),
    items: page.map(({ createdAt, ...person }) => ({
      ...person,
      connectionStatus: connectionStatuses.get(person.id) ?? "NONE",
    })),
    nextCursor,
    hasMore,
  };
};
