import { Role } from "@prisma/client";
import { z } from "zod";

export const peopleSearchQuery = z.object({
  q: z.string().trim().min(2).max(100),
  role: z.nativeEnum(Role).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().uuid().optional(),
});

export type PeopleSearchQuery = z.infer<typeof peopleSearchQuery>;
