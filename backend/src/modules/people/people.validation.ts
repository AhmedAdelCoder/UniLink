import { Role } from "@prisma/client";
import { z } from "zod";

export const peopleSearchQuery = z.object({

  q: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => (v ? v : undefined)) 
    .refine((v) => v === undefined || v.length >= 2, {
      message: "q must be at least 2 characters",
    }),
  role: z.nativeEnum(Role).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(300).optional(),
});

export type PeopleSearchQuery = z.infer<typeof peopleSearchQuery>;
