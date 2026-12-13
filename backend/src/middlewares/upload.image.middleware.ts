import multer from "multer";
import { Request, Response, NextFunction } from "express";
import { AppError } from "../utils/AppError.js";
import { sanitizeProfileImage } from "../utils/image-sanitize.js";

const MAX_PHOTO_SIZE = 5 * 1024 * 1024;

const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];

const upload = multer({
    storage: multer.memoryStorage(), 
    limits: { fileSize: MAX_PHOTO_SIZE, files: 1 },
    fileFilter: (_req, file, callback) => {
        if (!allowedMimeTypes.includes(file.mimetype)) {
            return callback(
                new AppError('Only JPEG, PNG and WebP images are allowed', 400)
            );
        }
        callback(null, true);
    },
});
const uploadSingleImage = (fieldName: string) =>
    (req: Request, res: Response, next: NextFunction) => {
        upload.single(fieldName)(req, res, async (err: unknown) => {
            if (err instanceof multer.MulterError) {
                if (err.code === "LIMIT_FILE_SIZE") {
                    return next(new AppError("Image must be 5MB or smaller", 413));
                }
                return next(new AppError(err.message, 400));
            }
            if (err) return next(err);

            if (!req.file) {
                return next(new AppError(`Image file is required (field name: ${fieldName})`, 400));
            }
            
            let cleanBuffer: Buffer;
            try {
                cleanBuffer = await sanitizeProfileImage(req.file.buffer);
            } catch {
                return next(new AppError("Invalid or corrupted image", 400));
            }

            req.file.buffer = cleanBuffer; 
            req.file.mimetype = "image/webp";

            next();
        });
    };

export const uploadProfilePhoto = uploadSingleImage('photo');
export const uploadCompanyLogo = uploadSingleImage('logo');

