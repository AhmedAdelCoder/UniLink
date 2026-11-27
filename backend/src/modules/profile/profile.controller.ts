import { Request , Response } from "express";
import { profileServices } from "./prfile.service.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { Role } from "@prisma/client";
import { AppError } from "../../utils/AppError.js";
import { recruiterProfileDTO, studentProfileDTO } from "./validations/profile.validations.js";


const profileService = new profileServices() ;

export const getMyProfle = asyncHandler(
    async(req : Request , res : Response) => {
        const userId : string = req.user!.userId ;

        const result = await profileService.getMyProfle(userId) ;

        res.status(200).json({
            success : true ,
            data : result
        });
    }
)

export const getUserProfile = asyncHandler(
    async(req : Request , res : Response) => {
        const userId : string = String(req.params.userId) ;
        
        const result = await profileService.getUserProfile(userId) ;

        res.status(200).json({
            success : true , 
            data : result             
        });
    }
)

export const updateUserProfile = asyncHandler(
    async(req : Request , res : Response) => {
        const userId : string = req.user!.userId ;
        const role : Role = req.user!.role ;       
        let result ;

        if(role === Role.student) {
            const data : studentProfileDTO = req.body ;
            result = await profileService.updateStudentProfile(userId , data) ;
        }
        else if(role === Role.recruiter) {
            const data : recruiterProfileDTO = req.body ;
            result = await profileService.updateRecruiterProfile(userId , data) ;
        }

        res.status(200).json({
            success : true ,
            data : result
        });
    }
)

export const updateProfilePhoto = asyncHandler(
    async(req : Request , res : Response) => {
        const userId : string = req.user!.userId ;
        const photoBuffer : Buffer = req.file!.buffer ;

        const result = await profileService.updateProfilePhoto(userId , photoBuffer) ;

        res.status(200).json({
            success : true ,
            data : result
        });
    }
)

export const deleteProfilePhoto = asyncHandler(
    async (req: Request, res: Response) => {
        const userId : string = req.user!.userId ;

        const result = await profileService.deleteProfilePhoto(userId);

        res.status(200).json({
            success: true,            
            data: result
        });
    }
);

export const updateProfileCv = asyncHandler(
    async (req: Request, res: Response) => {
        const userId: string = req.user!.userId;
        const cvBuffer : Buffer = req.file!.buffer ;
        const result = await profileService.updateProfileCv(userId, cvBuffer);

        res.status(200).json({ success: true, data : result });
    }
);

export const deleteProfileCv = asyncHandler(
    async (req: Request, res: Response) => {
        const userId: string = req.user!.userId;
        const result = await profileService.deleteProfileCv(userId);

        res.status(200).json({ success: true, data : result });
    }
);

export const updateCompanyLogo = asyncHandler(
    async (req: Request, res: Response) => {
        const userId: string = req.user!.userId;
        const logoBuffer : Buffer =  req.file!.buffer ;
        const data = await profileService.updateCompanyLogo(userId,logoBuffer);

        res.status(200).json({ success: true, data });
    }
);

export const deleteCompanyLogo = asyncHandler(
    async (req: Request, res: Response) => {
        const userId: string = req.user!.userId;
        const data = await profileService.deleteCompanyLogo(userId);

        res.status(200).json({ success: true, data });
    }
);