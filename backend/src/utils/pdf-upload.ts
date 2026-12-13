import { v2 as cloudinary, UploadApiResponse } from "cloudinary";
import { randomUUID } from "crypto";
import { AppError } from "./AppError.js";
import { Readable } from "stream";



export const uploadPdf = (
    buffer: Buffer,
    folder: string
): Promise<UploadApiResponse> =>
    new Promise((resolve, reject) => {
        const sourceStream = Readable.from(buffer);

        let settled = false;
        let sourceEnded = false;
        let uploadFinished = false;

        let uploadStream: ReturnType<
            typeof cloudinary.uploader.upload_stream
        >;

        const timeout = setTimeout(() => {
            fail(new AppError("PDF upload timed out", 502));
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
                    : new AppError("Failed to upload PDF", 502)
            );
        };

        uploadStream = cloudinary.uploader.upload_stream(
            {
                folder,
                resource_type: "raw",
                public_id: `${randomUUID()}.pdf`,
                use_filename: false,
            },
            (error, result) => {
                if (error) {
                    fail(new AppError("Failed to upload PDF", 502));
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
                fail(new AppError("PDF source stream closed prematurely", 502));
            }
        });

        uploadStream.on("close", () => {
            if (!uploadFinished && !settled) {
                fail(new AppError("PDF upload stream closed prematurely", 502));
            }
        });

        sourceStream.pipe(uploadStream);
    });



export const deletePdf = async (publicId: string) => {
    const result = await cloudinary.uploader.destroy(publicId, {
        resource_type: "raw",
        invalidate: true,
    });

    if (result.result !== "ok" && result.result !== "not found") {
        throw new AppError(`Cloudinary destroy failed: ${result.result}` , 502);
    }
};

export const safeDeletePdf = async (publicId: string) => {
    try {
        await deletePdf(publicId);
    } catch (err: unknown) {
        console.error(`Failed to delete Cloudinary PDF ${publicId}:`, err);
    }
};