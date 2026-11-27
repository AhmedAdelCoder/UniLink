import { JobStatus, Role , Prisma } from "@prisma/client";
import prisma from "../../config/postgres.js";
import { AppError } from "../../utils/AppError.js";
import { CreateJobInput, UpdateJobDTO } from "./validations/job.validation.js";
import { buildpage, PaginationQuery } from "../../utils/pagination.js";

const JOB_TRANSITIONS: Record<JobStatus, JobStatus[]> = {
    draft: [JobStatus.open, JobStatus.closed],
    open: [JobStatus.closed],
    closed: [JobStatus.open],
};

    const escapeLike = (value: string) => value.replace(/[!%_]/g,"!$&");


export class jobServices {

    // recruiter
    async createJob(data : CreateJobInput , recruiterId : string) {

        const { deadline , ...jobFields } = data;

        return await prisma.job.create({
            data : {
                recruiterId : recruiterId ,
                ...jobFields ,
                ...( (deadline !== undefined ) ? {deadline : new Date(deadline)} : {} )
            }
        });
    }

    async getMyJobs(recruiterId : string , pagination : PaginationQuery) {

        const  {limit , cursor} = pagination ;

        if(cursor) {
            const cursorJob = await prisma.job.findFirst({
                where : {
                    id : cursor ,
                    recruiterId : recruiterId
                } ,
                select : {
                    id : true
                }
            });

            if(!cursorJob) {
                throw new AppError("Invalid cursor" , 400) ;
            }
        }


        const rows = await prisma.job.findMany({
            where : {
                recruiterId : recruiterId
            } ,
            include : {
                _count : {
                    select : {applications : true}
                }
            }
            ,
            take : limit + 1 ,
            ...(cursor && { cursor : { id : cursor} , skip : 1 }) ,

            orderBy: [
                { createdAt : "desc"} ,
                { id : "desc"}
            ]
        });

        return buildpage(rows , limit) ;
    }

    // recruiter & student
    async getJobDetails(jobId : string , userId : string , role : Role ) {
        const job = await prisma.job.findUnique({
            where : {
                id : jobId
            }
        });

        if(!job) {
            throw new AppError("Job Not found" , 404) ;
        }

        const isOwner = job.recruiterId === userId ;

        if(role === Role.recruiter && !isOwner) {
            if(job.status !== JobStatus.open || (job.deadline !== null && job.deadline <= new Date())) {
                throw new AppError("job not found" , 404);
            }
        }

        if(role === Role.student) {
            if(job.status !== JobStatus.open || (job.deadline !== null && job.deadline <= new Date())) {
                throw new AppError("job not found" , 404);
            }
        }

        return job ;
    }

    async updateJob(jobId : string , recruiterId : string , data : UpdateJobDTO) {
        const job = await prisma.job.findFirst({
            where : {
                id : jobId ,
                recruiterId : recruiterId
            }
        });

        if(!job) {
            throw new AppError("Job Not found" , 404) ;
        }

        const { deadline, ...jobFields } = data;

        return await prisma.job.update({
            where : {
                id : jobId ,
                recruiterId : recruiterId
            } ,
            data : {
                ...jobFields ,
                ...((deadline !== undefined ) ? {deadline : new Date(deadline)} : {} )
            }
        });
    }

    async changeJobStatus(jobId : string , recruiterId : string , newStatus : JobStatus) {
        const job = await prisma.job.findFirst({
            where : {
                id : jobId ,
                recruiterId : recruiterId
            }
        });

        if(!job) {
            throw new AppError("Job Not found" , 404) ;
        }

        if(job.status === newStatus){
            return job ;
        }

        if(!JOB_TRANSITIONS[job.status].includes(newStatus)) {
            throw new AppError(`Cannot change job status from ${job.status} to ${newStatus}` , 409) ;
        }

        const result = await prisma.job.updateMany({
            where : {
                id : jobId ,
                recruiterId : recruiterId ,
                status : job.status
            } ,
            data : {
                status : newStatus
            }
        });

        if (result.count === 0) {
            throw new AppError("Job status was changed by someone else, please try again", 409);
        }

        return await prisma.job.findUnique({
            where : {
                id : jobId
            }
        });
    }

    async deleteJob(jobId : string , recruiterId : string) {
        const job = await prisma.job.findFirst({
            where : {
                id : jobId ,
                recruiterId : recruiterId
            }
        });

        if(!job) {
            throw new AppError("Job Not found" , 404) ;
        }

        await prisma.job.delete({
            where : {
                id : jobId ,
                recruiterId : recruiterId
            }
        });
    }

    // student & search    
    async getAllJobs(pagination : PaginationQuery){

        const {limit , cursor , search} = pagination ;
        const now = new Date() ;

        const normalizedSearch = search?.trim() ;

        const searchPattern = normalizedSearch ? `%${escapeLike(normalizedSearch)}%` : undefined;

        const publicCondition = Prisma.sql`
            j.status = ${JobStatus.open} AND (j.deadline IS NULL OR j.deadline > ${now})`
        
        const searchCondition = searchPattern ? Prisma.sql`
            AND(
                j.title ILIKE ${searchPattern} ESCAPE '!' 
                OR
                Exists(
                    SELECT 1 
                    FROM unnest(j.skills) As skill(value)
                    WHERE skill.value ILIKE ${searchPattern} ESCAPE '!'
                ) 
            )
        `
        : Prisma.empty;

        if(cursor) {
            const cursorRows = await prisma.$queryRaw<{id : string}[]>(
                Prisma.sql`
                    SELECT j.id
                    from jobs j
                    WHERE j.id = ${cursor}::uuid
                    LIMIT 1
                `
            );

            if(cursorRows.length  === 0) {
                throw new AppError("Invalid cursor" , 400);
            }
        }
        
        const cursorCondition = cursor
        ? Prisma.sql`
            AND (j.created_at, j.id) < (
                SELECT j2.created_at, j2.id
                FROM jobs j2
                WHERE j2.id = ${cursor}::uuid
            )
            `
        : Prisma.empty;

        const idRows = await prisma.$queryRaw<{id : string}[]>(
            Prisma.sql`
                SELECT j.id
                from jobs j
                WHERE ${publicCondition}
                    ${searchCondition}
                    ${cursorCondition}
                ORDER BY j.created_at DESC , j.id DESC
                LIMIT ${limit + 1}
            `
        );

        const page = buildpage(idRows , limit) ;

        const jobs = page.items.length > 0 ? await prisma.job.findMany({
            where : {
                id : { in : page.items.map(item => item.id)}
            }
        }) : [];

        const positionMap = new Map<string, number>(page.items.map((job, index) => [job.id, index]));

        jobs.sort((a, b) =>  positionMap.get(a.id)! - positionMap.get(b.id)! );

        return {
            items : jobs ,
            nextCursor : page.nextCursor
        } ;
    }
}