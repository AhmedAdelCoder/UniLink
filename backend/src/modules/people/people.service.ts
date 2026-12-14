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
const searchWhere = (
  viewerId: string,
  q: string,
  role?: Role,
): Prisma.UserWhereInput => ({
  deletedAt: null,
  id: { not: viewerId },
  fullName: { contains: q, mode: "insensitive" },
  ...(role ? { role } : {}),
});

const getConnectionStatuses = async (
  viewerId: string,
  people: Person[],
): Promise<Map<string, ConnectionState>> => {
  const personIds = people.map((person) => person.id);
  const relationsByPerson = new Map<string, ConnectionPairStatus>();
  if (personIds.length === 0) return new Map();

  const relations = await prisma.connection.findMany({
    where: {
      status: { in: [ConnectionStatus.pending, ConnectionStatus.accepted] },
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

export const searchPeople = async (
  viewerId: string,
  query: PeopleSearchQuery,
) => {
  const where = searchWhere(viewerId, query.q, query.role);

  if (query.cursor) {
    const cursorPerson = await prisma.user.findFirst({
      where: { AND: [where, { id: query.cursor }] },
      select: { id: true },
    });
    if (!cursorPerson) throw new AppError("Invalid cursor", 400);
  }

  const rows = await prisma.user.findMany({
    where,
    orderBy: [{ fullName: "asc" }, { id: "asc" }],
    take: query.limit + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    select: publicPersonSelect,
  });

  const hasMore = rows.length > query.limit;
  const items = hasMore ? rows.slice(0, query.limit) : rows;
  const connectionStatuses = await getConnectionStatuses(viewerId, items);

  return {
    items: items.map((person) => ({
      id: person.id,
      fullName: person.fullName,
      photoUrl: person.photoUrl,
      role: person.role,
      bio: person.bio,
      companyName: person.companyName,
      companyLogoUrl: person.companyLogoUrl,
      connectionStatus: connectionStatuses.get(person.id) ?? "NONE",
    })),
    nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null,
    hasMore,
  };
};
