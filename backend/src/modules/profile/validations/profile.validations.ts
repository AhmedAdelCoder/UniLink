import { z } from "zod";

const httpUrl = z.url({ protocol: /^https?$/ }).max(500);

const commonProfileSchema = {
    fullName: z.string().trim().min(2).max(150).optional(),
    bio: z.string().trim().max(1000).nullable().optional(),
    githubUrl: httpUrl.nullable().optional(),
    linkedinUrl: httpUrl.nullable().optional(),
    websiteUrl: httpUrl.nullable().optional(),
};

export const studentProfileSchema = z.object({
    ...commonProfileSchema,
    skills: z.array(z.string().trim().min(1).max(50)).max(50).optional(),
    projects: z.array(z.json()).max(20).optional(),
}).strict()
    .refine((data) => Object.keys(data).length > 0, {
        message: "At least one field must be provided",
    });

export const recruiterProfileSchema = z.object({
    ...commonProfileSchema,
    companyName: z.string().trim().min(2).max(150).optional(),
}).strict()
    .refine((data) => Object.keys(data).length > 0, {
        message: "At least one field must be provided",
    });

export type studentProfileDTO = z.infer<typeof studentProfileSchema>;
export type recruiterProfileDTO = z.infer<typeof recruiterProfileSchema>;
