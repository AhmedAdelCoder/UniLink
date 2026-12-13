import { z } from "zod";

export const paginationQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().uuid().optional(),
    search: z.string().trim().max(100).optional().transform(
    (value) => value || undefined),
});

export type PaginationQuery =  Omit<z.infer<typeof paginationQuerySchema>, "search"> & {search?: string | undefined;};

export const buildpage = <T extends {id : string}>(rows: T[] , limit: number) => {
    const hasMore = rows.length > limit ;
    const items = hasMore ? rows.slice(0 , limit) : rows ;

    return {
        items ,
        nextCursor : hasMore ? items[items.length - 1].id : null ,
    }
}