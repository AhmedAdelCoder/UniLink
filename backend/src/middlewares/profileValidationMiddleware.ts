import { Request , Response , NextFunction } from "express";
import { success, ZodSchema } from "zod";
import { Role } from "@prisma/client";
import { recruiterProfileSchema, studentProfileSchema } from "../modules/profile/validations/profile.validations.js";
import { error } from "node:console";

export const validateProfileData = (req : Request , res : Response , next : NextFunction) => {
    let schema : ZodSchema ;

    switch (req.user?.role) {
        case Role.student:
            schema = studentProfileSchema;
            break;
        
        case Role.recruiter:
            schema = recruiterProfileSchema;
            break;
    
        default:
            return res.status(403).json({
                success : false ,
                msg : "Unauthorized role"
            });            
    }

    const result = schema.safeParse(req.body) ;

    if(!result.success){
        return res.status(400).json({
            success : false ,
            msg : "Validation failed" ,
            error : result.error.flatten().fieldErrors ,
        });
    }

    req.body = result.data ;
    next();
}