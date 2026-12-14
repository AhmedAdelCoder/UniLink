import { z } from "zod";

const uuid = z.string().uuid();
export const userIdParams = z.object({ userId: uuid });
export const requestIdParams = z.object({ id: uuid });
export const sendRequestBody = z.object({ receiverId: uuid });
export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: uuid.optional(),
});
export type ListQuery = z.infer<typeof listQuery>;
