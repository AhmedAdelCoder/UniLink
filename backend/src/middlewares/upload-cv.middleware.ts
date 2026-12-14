import multer from "multer";
import { Request, Response, NextFunction } from "express";
import { AppError } from "../utils/AppError.js";
import { isValidPdf } from "../utils/pdf-validate.js";

const MAX_CV_SIZE = 5 * 1024 * 1024;

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_CV_SIZE, files: 1 },
    fileFilter: (_req, file, cb) => {
        if (file.mimetype !== "application/pdf") {
            return cb(new AppError("Only PDF files are allowed", 400));
        }
        cb(null, true);
    },
});

export const uploadCv = (req: Request, res: Response, next: NextFunction) => {
    upload.single("cv")(req, res, async (err: unknown) => {
        if (err instanceof multer.MulterError) {
            if (err.code === "LIMIT_FILE_SIZE") {
                return next(new AppError("CV must be 5MB or smaller", 413));
            }
            return next(new AppError(err.message, 400));
        }
        if (err) return next(err);

        if (!req.file) {
            return next(new AppError("CV file is required (field name: cv)", 400));
        }

        try {
            if (!(await isValidPdf(req.file.buffer))) {
                return next(new AppError("Invalid or corrupted PDF file", 400));
            }
            next();
        } catch (error) {
            next(error);
        }
    });
};
