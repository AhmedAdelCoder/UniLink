import { Readable } from 'node:stream';
import { UploadApiResponse } from 'cloudinary';
import cloudinary from '../config/cloudinary.js';
import { AppError } from '../utils/AppError.js';

export const uploadImage = async (
    buffer: Buffer,
    folder: string
): Promise<UploadApiResponse> => {
    return new Promise((resolve, reject) => {
        const sourceStream = Readable.from(buffer);

        let settled = false;
        let sourceEnded = false;
        let uploadFinished = false;

        let uploadStream: ReturnType<
            typeof cloudinary.uploader.upload_stream
        >;

        const timeout = setTimeout(() => {
            fail(new AppError("Image upload timed out", 502));
        }, 60_000);

        const cleanup = () => {
            clearTimeout(timeout);
        };

        const fail = (error: unknown) => {
            if (settled) return;

            settled = true;
            cleanup();

            sourceStream.destroy();

            if (uploadStream && !uploadStream.destroyed) {
                uploadStream.destroy();
            }

            reject(
                error instanceof AppError
                    ? error
                    : new AppError("Failed to upload image", 502)
            );
        };

        uploadStream = cloudinary.uploader.upload_stream(
            {
                folder,
                resource_type: "image",
            },
            (error, result) => {
                if (error) {
                    // Log the real Cloudinary reason (server-side only, never send to client)
                    console.error("Cloudinary upload error:", {
                        message: error.message,
                        http_code: error.http_code,
                        name: error.name,
                    });
                    fail(new AppError("Failed to upload image", 502));
                    return;
                }

                if (!result) {
                    fail(
                        new AppError(
                            "Cloudinary returned no upload result",
                            502
                        )
                    );
                    return;
                }

                if (settled) return;

                settled = true;
                cleanup();
                resolve(result);
            }
        );

        sourceStream.on("end", () => {
            sourceEnded = true;
        });

        uploadStream.on("finish", () => {
            uploadFinished = true;
        });

        sourceStream.on("error", fail);
        uploadStream.on("error", fail);

        sourceStream.on("close", () => {
            if (!sourceEnded) {
                fail(new AppError("Image source stream closed prematurely", 502));
            }
        });

        uploadStream.on("close", () => {
            if (!uploadFinished && !settled) {
                fail(new AppError("Image upload stream closed prematurely", 502));
            }
        });

        sourceStream.pipe(uploadStream);
    });
};

export const deleteImage = async (publicId: string): Promise<void> => {
    const result = await cloudinary.uploader.destroy(publicId, {
        resource_type: "image",
        invalidate: true,
    });

    if (result.result !== 'ok' && result.result !== 'not found') {
        throw new AppError("Failed to delete image from Cloudinary", 502);
    }
};

export const safeDeleteImage = async (publicId: string) => {
    try {
        await deleteImage(publicId);
    } catch (err: unknown) {
        console.error(`Failed to delete Cloudinary image ${publicId}:`, err);
    }
};