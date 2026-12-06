import type {ImageContent, Model} from "@earendil-works/pi-ai";
import type {ImageLimits, ImageProcessor} from "@earendil-works/pi-durable/tools";
import {DEFAULT_IMAGE_LIMITS} from "@earendil-works/pi-durable/tools";

/** Formats every provider takes inline (pi-durable's `INLINE_IMAGE_TYPES`, which its tools entry does not export). */
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function limitsOf(model: Model<never> | undefined): ImageLimits {
  const resize = model?.inputLimits?.images?.resize;
  return {
    maxWidth: resize?.maxWidth ?? DEFAULT_IMAGE_LIMITS.maxWidth,
    maxHeight: resize?.maxHeight ?? DEFAULT_IMAGE_LIMITS.maxHeight,
    maxBytes: resize?.maxBytes ?? DEFAULT_IMAGE_LIMITS.maxBytes,
  };
}

/**
 * The images of a message as the model takes them: through the engine's image processor, which converts formats
 * providers do not take inline and fits the model's limits. The hints tell the model what changed, so it does not misread
 * a resized image.
 */
export async function prepareImages(
  images: readonly ImageContent[],
  options: {readonly autoResize: boolean; readonly model: Model<never> | undefined; readonly processor: ImageProcessor | undefined}
): Promise<{readonly images: ImageContent[]; readonly hints: string[]}> {
  const prepared: ImageContent[] = [];
  const hints: string[] = [];
  for (const image of images) {
    const base = image.mimeType.split(";")[0]?.trim().toLowerCase() ?? image.mimeType;
    const mimeType = base === "image/jpg" ? "image/jpeg" : base;
    const inline = INLINE_IMAGE_TYPES.has(mimeType);
    if (!options.processor || (inline && !options.autoResize)) {
      if (inline) prepared.push({type: "image", data: image.data, mimeType});
      else hints.push("[Image omitted: could not be converted to a supported inline image format.]");
      continue;
    }
    const limits = options.autoResize ? limitsOf(options.model) : {maxWidth: Number.MAX_SAFE_INTEGER, maxHeight: Number.MAX_SAFE_INTEGER, maxBytes: Number.MAX_SAFE_INTEGER};
    // A copy in its own memory: the worker takes the bytes' buffer, and a small Buffer shares Node's pool.
    const bytes = new Uint8Array(Buffer.from(image.data, "base64"));
    const result = await options.processor.prepare(bytes, mimeType, limits).catch(() => undefined);
    if (!result) {
      hints.push(
        inline ? "[Image omitted: could not be resized below the inline image size limit.]" : "[Image omitted: could not be converted to a supported inline image format.]"
      );
      continue;
    }
    if (result.convertedFrom && !inline) hints.push(`[Image converted from ${result.convertedFrom} to ${result.mimeType}.]`);
    if (result.resized) {
      const {from, to} = result.resized;
      hints.push(
        `[Image: original ${from.width}x${from.height}, displayed at ${to.width}x${to.height}. Multiply coordinates by ${(from.width / to.width).toFixed(2)} to map to original image.]`
      );
    }
    prepared.push({type: "image", data: result.data, mimeType: result.mimeType});
  }
  return {images: prepared, hints};
}
