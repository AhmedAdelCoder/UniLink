import { Request, Response } from "express";
import { z } from "zod";
import { Role } from "@prisma/client";
import { profileServices } from "./profile.service.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { AppError } from "../../utils/AppError.js";
import { recruiterProfileDTO, studentProfileDTO } from "./validations/profile.validations.js";

const profileService = new profileServices();

export const getMyProfle = asyncHandler(
    async (req: Request, res: Response) => {
        const result = await profileService.getMyProfle(req.user!.userId);
        res.status(200).json({ success: true, data: result });
    }
);

export const getUserProfile = asyncHandler(
    async (req: Request, res: Response) => {
        const userId = z.uuid().safeParse(req.params.userId);
        if (!userId.success) {
            throw new AppError("Invalid user id", 400);
        }

        const result = await profileService.getUserProfile(userId.data);
        res.status(200).json({ success: true, data: result });
    }
);

export const updateUserProfile = asyncHandler(
    async (req: Request, res: Response) => {
        const userId: string = req.user!.userId;
        const role: Role = req.user!.role;

        const result = role === Role.student
            ? await profileService.updateStudentProfile(userId, req.body as studentProfileDTO)
            : await profileService.updateRecruiterProfile(userId, req.body as recruiterProfileDTO);

        res.status(200).json({ success: true, data: result });
    }
);

export const updateProfilePhoto = asyncHandler(
    async (req: Request, res: Response) => {
        const result = await profileService.updateProfilePhoto(req.user!.userId, req.file!.buffer);
        res.status(200).json({ success: true, data: result });
    }
);

export const deleteProfilePhoto = asyncHandler(
    async (req: Request, res: Response) => {
        const result = await profileService.deleteProfilePhoto(req.user!.userId);
        res.status(200).json({ success: true, data: result });
    }
);

export const updateProfileCv = asyncHandler(
    async (req: Request, res: Response) => {
        const result = await profileService.updateProfileCv(req.user!.userId, req.file!.buffer);
        res.status(200).json({ success: true, data: result });
    }
);

export const deleteProfileCv = asyncHandler(
    async (req: Request, res: Response) => {
        const result = await profileService.deleteProfileCv(req.user!.userId);
        res.status(200).json({ success: true, data: result });
    }
);

export const updateCompanyLogo = asyncHandler(
    async (req: Request, res: Response) => {
        const data = await profileService.updateCompanyLogo(req.user!.userId, req.file!.buffer);
        res.status(200).json({ success: true, data });
    }
);

export const deleteCompanyLogo = asyncHandler(
    async (req: Request, res: Response) => {
        const data = await profileService.deleteCompanyLogo(req.user!.userId);
        res.status(200).json({ success: true, data });
    }
);
