import { Prisma, Role } from "@prisma/client";
import prisma from "../../config/postgres.js";
import { AppError } from "../../utils/AppError.js";
import { uploadImage } from "../../utils/image-upload.js";
import { safeDeleteImage } from "../../utils/image-upload.js";
import { safeDeletePdf, uploadPdf } from "../../utils/pdf-upload.js";
import { recruiterProfileDTO, studentProfileDTO } from "./validations/profile.validations.js";

export const studentProfileSelect = {
  id: true,
  fullName: true,
  role: true,
  photoUrl: true,
  bio: true,
  skills: true,
  projects: true,
  githubUrl: true,
  websiteUrl: true,
  cvUrl: true,
} satisfies Prisma.UserSelect;

export const recruiterProfileSelect = {
  id: true,
  fullName: true,
  role: true,
  photoUrl: true,
  bio: true,
  websiteUrl: true,
  companyName: true,
  companyLogoUrl : true
} satisfies Prisma.UserSelect;


export class profileServices {

    async getMyProfle(userId : string) {
        const profile = await prisma.user.findFirst({
            where: {
                id: userId,
                deletedAt: null
            },
            omit: {
                passwordHash: true
            }
        });

        if(!profile) {
            throw new AppError("user not found" , 404);
        }

        return profile ;
    }

    async getUserProfile(userId : string) {
        const user = await prisma.user.findFirst({
            where : { 
                id : userId ,
                deletedAt : null
            }
        });

        if(!user) {
            throw new AppError("user not found" , 404) ;
        }

        const select = user.role === "student" ? studentProfileSelect : recruiterProfileSelect ;

        const profile = await prisma.user.findUnique({
            where : {
                id : userId ,
                deletedAt : null
            } ,            
            select : select ,
        });

        return profile ;
    }

    async updateStudentProfile(userId : string , data : studentProfileDTO) {
        const student = await prisma.user.findFirst({
            where : {
                id : userId , 
                deletedAt : null ,                
            }
        });

        if(!student) {
            throw new AppError("student not found" , 404) ;
        }

        if(student.role !== Role.student) {
            throw new AppError("Forbidden" , 403) ;
        }

        return await prisma.user.update({
            where : {
                id : userId ,
                deletedAt : null ,
                role : Role.student
            } ,
            data : data ,
            select : studentProfileSelect
        });
    }

    async updateRecruiterProfile(userId : string , data : recruiterProfileDTO) {
        const recruiter = await prisma.user.findFirst({
            where : {
                id : userId ,
                deletedAt : null
            }
        }); 

        if(!recruiter) {
            throw new AppError("recruiter not found" , 404) ;
        }

        if(recruiter.role !== Role.recruiter) {
            throw new AppError("Forbidden" , 403) ;
        }

        return await prisma.user.update({
            where : {
                id : userId ,
                role : Role.recruiter ,
                deletedAt : null
            } ,
            data : data ,
            select : recruiterProfileSelect ,
        });
    }

    async updateProfilePhoto(userId : string , photoBuffer : Buffer) {
        const user = await prisma.user.findFirst({
            where : {
                id  : userId ,
                deletedAt : null
            } ,
            select : {
                photoPublicId : true
            }
        });

        if(!user) {
            throw new AppError("user not found" , 404);
        }        
       
        const uploadedImage = await uploadImage(photoBuffer , 'unilink/profile-photos')
            .catch((err : unknown) => {
                console.error("Cloudinary upload failed:", err);
                throw new AppError("Failed to upload image", 502);
            })
            
        let count = 0 ;        
        try {
            const result = await prisma.user.updateMany({
                where : {
                    id : userId ,
                    deletedAt : null ,
                    photoPublicId : user.photoPublicId
                } ,
                data : {
                    photoUrl : uploadedImage.secure_url ,
                    photoPublicId : uploadedImage.public_id
                }
            });

            count = result.count ;
        }
        catch(err : unknown) {
            await safeDeleteImage(uploadedImage.public_id) ;
            throw err ;
        }

        if(count === 0) {
            await safeDeleteImage(uploadedImage.public_id) ;
            throw new AppError("Profile was modified, please try again" , 409) ;
        }

        if(user.photoPublicId) {
            await safeDeleteImage(user.photoPublicId) ;
        }

        return {
            id : userId ,
            photoUrl : uploadedImage.secure_url
        }
    }

    async deleteProfilePhoto(userId : string) {
        const user = await prisma.user.findFirst({
            where : {
                id : userId ,
                deletedAt : null , 
            } ,
            select : {
                photoPublicId : true
            }
        });

        if(!user) {
            throw new AppError("user not found" , 404);
        }

        if(!user.photoPublicId) {
            return { id: userId, photoUrl: null };
        }

        const result = await prisma.user.updateMany({
            where : {
                id : userId , 
                deletedAt : null ,
                photoPublicId : user.photoPublicId
            } ,
            data : {
                photoPublicId : null ,
                photoUrl : null
            }
        });

        if(result.count === 0) {
            throw new AppError("Profile was modified, please try again" , 409) ;
        }

        await safeDeleteImage(user.photoPublicId) ;

        return { 
            id : userId ,
            photoUrl : null
        }
    }  

    async updateProfileCv(userId: string, cvBuffer: Buffer) {
        const user = await prisma.user.findFirst({
            where: { 
                id: userId, 
                deletedAt: null
            },
            select: { 
                cvPublicId: true 
            }
        });

        if (!user) {
            throw new AppError("user not found", 404);
        }

        const uploadedCv = await uploadPdf(cvBuffer, "unilink/profile-cvs")
            .catch((err: unknown) => {
                console.error("Cloudinary CV upload failed:", err);
                throw new AppError("Failed to upload CV", 502);
            });

        let count = 0;
        try {
            const result = await prisma.user.updateMany({
                where: {
                    id: userId,
                    deletedAt: null,
                    cvPublicId: user.cvPublicId
                },
                data: {
                    cvUrl: uploadedCv.secure_url,
                    cvPublicId: uploadedCv.public_id
                }
            });
            count = result.count;
        }
        catch (err: unknown) {
            await safeDeletePdf(uploadedCv.public_id);
            throw err;
        }

        if (count === 0) {
            await safeDeletePdf(uploadedCv.public_id);
            throw new AppError("Profile was modified, please try again", 409);
        }

        if (user.cvPublicId) {
            await safeDeletePdf(user.cvPublicId);
        }

        return { id: userId, cvUrl: uploadedCv.secure_url };
    }

    async deleteProfileCv(userId: string) {
        const user = await prisma.user.findFirst({
            where: { 
                id: userId, 
                deletedAt: null 
            },
            select: { 
                cvPublicId: true
            }
        });

        if (!user) {
            throw new AppError("user not found", 404);
        }

        if (!user.cvPublicId) {
            return { id: userId, cvUrl: null };
        }

        const result = await prisma.user.updateMany({
            where: {
                id: userId,
                deletedAt: null,
                cvPublicId: user.cvPublicId
            },
            data: {
                cvPublicId: null,
                cvUrl: null
            }
        });

        if (result.count === 0) {
            throw new AppError("Profile was modified, please try again", 409);
        }

        await safeDeletePdf(user.cvPublicId);

        return { id: userId, cvUrl: null };
    }

    // recruiter
    async updateCompanyLogo(userId: string, logoBuffer: Buffer) {
        const user = await prisma.user.findFirst({
            where: { id: userId, deletedAt: null },
            select: { companyLogoPublicId: true }
        });

        if (!user) {
            throw new AppError("user not found", 404);
        }

        const uploadedLogo = await uploadImage(logoBuffer, 'unilink/company-logos')
            .catch((err: unknown) => {
                console.error("Cloudinary upload failed:", err);
                throw new AppError("Failed to upload image", 502);
            });

        let count = 0;
        try {
            const result = await prisma.user.updateMany({
                where: {
                    id: userId,
                    deletedAt: null,
                    companyLogoPublicId: user.companyLogoPublicId
                },
                data: {
                    companyLogoUrl: uploadedLogo.secure_url,
                    companyLogoPublicId: uploadedLogo.public_id
                }
            });
            count = result.count;
        }
        catch (err: unknown) {
            await safeDeleteImage(uploadedLogo.public_id);
            throw err;
        }

        if (count === 0) {
            await safeDeleteImage(uploadedLogo.public_id);
            throw new AppError("Profile was modified, please try again", 409);
        }

        if (user.companyLogoPublicId) {
            await safeDeleteImage(user.companyLogoPublicId);
        }

        return {
            id: userId,
            companyLogoUrl: uploadedLogo.secure_url
        };
    }

    async deleteCompanyLogo(userId: string) {
        const user = await prisma.user.findFirst({
            where: { id: userId, deletedAt: null },
            select: { companyLogoPublicId: true }
        });

        if (!user) {
            throw new AppError("user not found", 404);
        }

        if (!user.companyLogoPublicId) {
            return { id: userId, companyLogoUrl: null };
        }

        const result = await prisma.user.updateMany({
            where: {
                id: userId,
                deletedAt: null,
                companyLogoPublicId: user.companyLogoPublicId
            },
            data: {
                companyLogoPublicId: null,
                companyLogoUrl: null
            }
        });

        if (result.count === 0) {
            throw new AppError("Profile was modified, please try again", 409);
        }

        await safeDeleteImage(user.companyLogoPublicId);

        return { id: userId, companyLogoUrl: null };
    }
}



// get my profle *

// get user profile *
    // not apear user email

// update my profile *
   // => based on role , recruiter => have a company  or student

// upload profile photo *

// Delete Profile Photo *

// Update CV => upload cv *
    // update cv 

// Delete CV *

// update companylogo

// delete companylogo

// 9 apis.