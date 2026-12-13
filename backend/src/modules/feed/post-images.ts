export type ImageInput = {
  image_url?: string | null;
  image_urls?: string[];
};

// undefined = the client did not touch images.
export const resolveImages = (input: ImageInput): string[] | undefined => {
  if (input.image_urls !== undefined) return input.image_urls;
  if (input.image_url !== undefined) {
    return input.image_url ? [input.image_url] : [];
  }
  return undefined;
};

// image_urls is the source of truth; image_url mirrors its first item for old readers.
export const imageFields = (images: string[]) => ({
  image_urls: images,
  image_url: images[0] ?? null,
});