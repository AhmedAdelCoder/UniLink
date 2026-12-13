import sharp from "sharp";

const ALLOWED_FORMATS = ["jpeg", "png", "webp"];
const MAX_INPUT_PIXELS = 25_000_000; 

export const sanitizeProfileImage = async (input: Buffer): Promise<Buffer> => {
    const image = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS });

    const { format } = await image.metadata();
    if (!format || !ALLOWED_FORMATS.includes(format)) {
        throw new Error("Unsupported image format");
    }

    return image
        .rotate() 
        .resize(512, 512, { fit: "cover", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
};