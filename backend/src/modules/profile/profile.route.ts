import { Router } from "express";
import { authLimiter } from "../../middlewares/rateLimiter.js";
import { authMiddleware } from "../../middlewares/authmiddleware.js";
import { Role } from "@prisma/client";
import { deleteCompanyLogo, deleteProfileCv, deleteProfilePhoto, getMyProfle, getUserProfile, updateCompanyLogo, updateProfileCv, updateProfilePhoto, updateUserProfile } from "./profile.controller.js";
import { uploadCompanyLogo, uploadProfilePhoto } from "../../middlewares/upload.image.middleware.js";
import { uploadCv } from "../../middlewares/upload-cv.middleware.js";
import { validateProfileData } from "../../middlewares/profileValidationMiddleware.js";

const profileRouter = Router() ;

profileRouter.get('/me' , authLimiter , authMiddleware([Role.recruiter , Role.student]) , getMyProfle) ;
profileRouter.get('/:userId' , authLimiter , authMiddleware([Role.recruiter , Role.student]) , getUserProfile) ;
profileRouter.patch('/me' , authLimiter , authMiddleware([Role.student , Role.recruiter]) , validateProfileData , updateUserProfile )
profileRouter.patch('/me/photo' , authLimiter , authMiddleware([Role.student , Role.recruiter]) , uploadProfilePhoto , updateProfilePhoto) ;
profileRouter.delete('/me/photo', authLimiter , authMiddleware([Role.recruiter , Role.student]), deleteProfilePhoto);
profileRouter.patch('/me/cv', authLimiter , authMiddleware([Role.student]), uploadCv , updateProfileCv);
profileRouter.delete('/me/cv', authLimiter , authMiddleware([Role.student]), deleteProfileCv);
profileRouter.patch('/me/company-logo', authLimiter , authMiddleware([Role.recruiter]), uploadCompanyLogo, updateCompanyLogo);
profileRouter.delete('/me/company-logo', authLimiter , authMiddleware([Role.recruiter]), deleteCompanyLogo);

export default profileRouter ;