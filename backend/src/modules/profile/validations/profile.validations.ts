import {json, z} from 'zod' ;


const commonProfileSchema = {
  fullName: z.string().min(2).max(150).optional(),
  bio: z.string().optional(),
  githubUrl: z.string().url().optional(),
  linkedinUrl: z.string().url().optional(),
  websiteUrl: z.string().url().optional(),
};

export const studentProfileSchema = z.object({
  ...commonProfileSchema,
  skills: z.array(z.string()).optional(),
  projects: z.array(z.json()).optional(),
}).strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export const recruiterProfileSchema = z.object({
  ...commonProfileSchema,
  companyName: z.string().min(2).max(150).optional(),  
}).strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export type studentProfileDTO = z.infer<typeof studentProfileSchema>;
export type recruiterProfileDTO = z.infer<typeof recruiterProfileSchema>;
