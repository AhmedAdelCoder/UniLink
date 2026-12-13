import { ApplicationStatus } from "@prisma/client";
import { z } from "zod";

export const changeApplicationStatusSchema = z.object({
  status: z.enum([ApplicationStatus.accepted , ApplicationStatus.rejected , ApplicationStatus.reviewed]),
}).strict();

export type ChangeApplicationStatusDTO = z.infer<typeof changeApplicationStatusSchema>;
