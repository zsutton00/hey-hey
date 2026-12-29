import {
  ImageSectionContentMimeTypeEnum,
  WorkItemTypeSectionDefinitionKindEnum,
  type ImageSectionContent,
  type WorkItemTypeSectionDefinition,
} from "../../api";
import {
  HOSTED_IMAGE_UPLOAD_POLICY,
  type ImageUploadPolicy,
} from "../../contexts/ImageUploadPolicyContext";
import { logger } from "../../utils/logger";

export const IMAGE_SECTION_SCHEMA_REF =
  "#/components/schemas/ImageSectionContent";

/** Hosted ceiling: uploads are shrunk to it, and larger stored images are called out. */
export const IMAGE_SECTION_MAX_BYTES = 1_000_000;

const SUPPORTED_MIME_TYPES: readonly string[] = Object.values(
  ImageSectionContentMimeTypeEnum,
);

/**
 * Image rendering is selected by the effective registry definition (json kind
 * plus the registered schemaRef), never by a work-item type key.
 */
export const isImageSectionDefinition = (
  definition:
    Pick<WorkItemTypeSectionDefinition, "kind" | "schemaRef"> | undefined,
): boolean =>
  definition?.kind === WorkItemTypeSectionDefinitionKindEnum.Json &&
  definition.schemaRef === IMAGE_SECTION_SCHEMA_REF;

export type ImageSectionValue =
  | { status: "absent" }
  | { status: "valid"; image: ImageSectionContent }
  | { status: "invalid" };

/**
 * Reads a stored or proposed image section. Materialized sections arrive as
 * JSON text and proposed sections as objects; empty content means absence.
 */
export const readImageSection = (content: unknown): ImageSectionValue => {
  if (content === undefined || content === null) return { status: "absent" };
  let value: unknown = content;
  if (typeof content === "string") {
    if (!content.trim()) return { status: "absent" };
    try {
      value = JSON.parse(content);
    } catch {
      return { status: "invalid" };
    }
  }
  if (typeof value !== "object" || value === null) return { status: "invalid" };
  const { mimeType, data, resizedFrom } = value as Partial<ImageSectionContent>;
  if (
    typeof mimeType !== "string" ||
    !SUPPORTED_MIME_TYPES.includes(mimeType) ||
    typeof data !== "string" ||
    !data
  ) {
    return { status: "invalid" };
  }
  return {
    status: "valid",
    image: { mimeType, data, ...(resizedFrom ? { resizedFrom } : {}) },
  };
};

export const serializeImageSection = (image: ImageSectionContent): string =>
  JSON.stringify({ mimeType: image.mimeType, data: image.data });

export const imageSectionDataUrl = (image: ImageSectionContent): string =>
  `data:${image.mimeType};base64,${image.data}`;

const sniffMimeType = (bytes: Uint8Array): string | undefined => {
  const startsWith = (signature: readonly number[], offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte);
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return ImageSectionContentMimeTypeEnum.ImagePng;
  }
  if (startsWith([0xff, 0xd8, 0xff])) {
    return ImageSectionContentMimeTypeEnum.ImageJpeg;
  }
  if (
    startsWith([0x52, 0x49, 0x46, 0x46]) &&
    startsWith([0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return ImageSectionContentMimeTypeEnum.ImageWebp;
  }
  return undefined;
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
};

const readBytes = (file: Blob): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });

export interface ImageShrinkSummary {
  from: { bytes: number; mimeType: string };
  to: { bytes: number; mimeType: string };
}

export type ImageFileEncoding =
  | { status: "ok"; image: ImageSectionContent; shrunk?: ImageShrinkSummary }
  | { status: "error"; message: string };

const WEBP = ImageSectionContentMimeTypeEnum.ImageWebp;
const JPEG = ImageSectionContentMimeTypeEnum.ImageJpeg;
const PNG = ImageSectionContentMimeTypeEnum.ImagePng;

/** Lossy quality ladder tried at each size before scaling down again. */
const SHRINK_QUALITIES = [0.85, 0.7, 0.5] as const;
const SHRINK_SCALE_STEP = 0.8;
const SHRINK_MAX_ENCODES = 12;

const SHRINK_FAILED_MESSAGE =
  "Couldn't shrink this image under 1 MB — try a smaller or simpler image.";
const DECODE_FAILED_MESSAGE =
  "Couldn't read this image to shrink it. Re-export it as a PNG, JPEG, or WebP file and try again.";

type Canvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface DrawingSurface {
  context: Canvas2D;
  encode: (type: string, quality?: number) => Promise<Blob | null>;
}

/** Browser canvas boundary: OffscreenCanvas when available, else <canvas>. */
const createSurface = (
  width: number,
  height: number,
): DrawingSurface | null => {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) return null;
    return {
      context,
      encode: (type, quality) =>
        canvas.convertToBlob({ type, quality }).catch(() => null),
    };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  return {
    context,
    encode: (type, quality) =>
      new Promise((resolve) => canvas.toBlob(resolve, type, quality)),
  };
};

const hasTransparentPixels = (
  context: Canvas2D,
  width: number,
  height: number,
) => {
  const { data } = context.getImageData(0, 0, width, height);
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] < 255) return true;
  }
  return false;
};

/**
 * Some browsers return PNG when asked for WebP; probe once with a tiny canvas
 * and trust only the type the browser actually produced.
 */
const canEncodeWebp = async (): Promise<boolean> => {
  const probe = createSurface(1, 1);
  const blob = await probe?.encode(WEBP, 0.8);
  return blob?.type === WEBP;
};

/**
 * Shrinks an oversized image in the browser: lowers quality first, then
 * scales both dimensions by the same factor. Transparent images are never
 * re-encoded as JPEG. Animated images keep only their first frame.
 */
const shrinkImage = async (
  file: Blob,
  sourceMimeType: string,
): Promise<ImageFileEncoding> => {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch (error) {
    logger.warn("content", "Image decode failed before shrinking", error);
    return { status: "error", message: DECODE_FAILED_MESSAGE };
  }

  try {
    const { width, height } = bitmap;
    const fullSize = createSurface(width, height);
    if (!fullSize) {
      logger.warn("content", "No 2D canvas available for shrinking an image");
      return { status: "error", message: DECODE_FAILED_MESSAGE };
    }
    fullSize.context.drawImage(bitmap, 0, 0);

    const transparent =
      sourceMimeType !== JPEG &&
      hasTransparentPixels(fullSize.context, width, height);
    const webp = await canEncodeWebp();
    const targetType = webp ? WEBP : transparent ? PNG : JPEG;
    const qualities: readonly (number | undefined)[] =
      targetType === PNG ? [undefined] : SHRINK_QUALITIES;

    let scale = 1;
    let encodes = 0;
    while (encodes < SHRINK_MAX_ENCODES) {
      const scaledWidth = Math.max(1, Math.round(width * scale));
      const scaledHeight = Math.max(1, Math.round(height * scale));
      const surface =
        scale === 1 ? fullSize : createSurface(scaledWidth, scaledHeight);
      if (!surface) break;
      if (scale !== 1) {
        surface.context.drawImage(bitmap, 0, 0, scaledWidth, scaledHeight);
      }

      for (const quality of qualities) {
        if (encodes >= SHRINK_MAX_ENCODES) break;
        encodes += 1;
        const blob = await surface.encode(targetType, quality);
        if (!blob || blob.size > IMAGE_SECTION_MAX_BYTES) continue;

        const bytes = await readBytes(blob);
        const producedType = sniffMimeType(bytes);
        if (producedType !== targetType) {
          logger.warn(
            "content",
            `Browser produced ${producedType ?? "an unknown format"} when asked for ${targetType}`,
          );
          return { status: "error", message: SHRINK_FAILED_MESSAGE };
        }
        return {
          status: "ok",
          image: {
            mimeType: producedType as ImageSectionContent["mimeType"],
            data: toBase64(bytes),
          },
          shrunk: {
            from: { bytes: file.size, mimeType: sourceMimeType },
            to: { bytes: bytes.length, mimeType: producedType },
          },
        };
      }
      scale *= SHRINK_SCALE_STEP;
    }
    logger.warn("content", "Image could not be shrunk under the limit", {
      sourceMimeType,
      targetType,
      width,
      height,
      encodes,
    });
    return { status: "error", message: SHRINK_FAILED_MESSAGE };
  } finally {
    bitmap.close();
  }
};

/**
 * Encodes a local file into the generated mimeType/data payload. Files within
 * the policy's limit are stored exactly as supplied; larger ones are shrunk in
 * the browser or refused, as the policy says. These checks give actionable feedback before save; server
 * validation remains authoritative and never resizes.
 */
export const encodeImageFile = async (
  file: Blob & { name?: string },
  { oversize, maxBytes }: ImageUploadPolicy = HOSTED_IMAGE_UPLOAD_POLICY,
): Promise<ImageFileEncoding> => {
  const bytes = await readBytes(file);
  const mimeType = sniffMimeType(bytes);
  if (!mimeType) {
    return {
      status: "error",
      message: "Unsupported image. Choose a PNG, JPEG, or WebP file.",
    };
  }
  if (file.type && file.type !== mimeType) {
    return {
      status: "error",
      message: `File is labelled ${file.type} but its contents are ${mimeType}. Re-export the image and try again.`,
    };
  }
  if (bytes.length > maxBytes) {
    if (oversize === "shrink") {
      return shrinkImage(file, mimeType);
    }
    return {
      status: "error",
      message: `This image is ${formatBytes(bytes.length)}. Choose one up to ${formatBytes(maxBytes)}.`,
    };
  }
  return {
    status: "ok",
    image: {
      mimeType: mimeType as ImageSectionContent["mimeType"],
      data: toBase64(bytes),
    },
  };
};

const formatBytes = (bytes: number): string =>
  bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1_000))} KB`;

const FORMAT_NAMES: Record<string, string> = {
  [PNG]: "PNG",
  [JPEG]: "JPEG",
  [WEBP]: "WebP",
};

const decodedLength = (data: string): number =>
  (data.length / 4) * 3 -
  (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);

/** "Resized from 2.1 MB PNG to 840 KB WebP", for an image shrunk before it was proposed. */
export const describeImageResize = ({
  mimeType,
  data,
  resizedFrom,
}: ImageSectionContent): string | undefined =>
  resizedFrom &&
  `Resized from ${formatBytes(resizedFrom.bytes)} ${FORMAT_NAMES[resizedFrom.mimeType]} to ${formatBytes(decodedLength(data))} ${FORMAT_NAMES[mimeType]}`;

/** "Large image (5.0 MB)", for a stored image kept at full size. */
export const describeLargeImage = ({
  data,
}: ImageSectionContent): string | undefined => {
  const bytes = decodedLength(data);
  return bytes > IMAGE_SECTION_MAX_BYTES
    ? `Large image (${formatBytes(bytes)})`
    : undefined;
};

/** "Shrunk from 3.2 MB PNG to 840 KB WebP" */
export const describeImageShrink = ({ from, to }: ImageShrinkSummary): string =>
  `Shrunk from ${formatBytes(from.bytes)} ${FORMAT_NAMES[from.mimeType]} to ${formatBytes(to.bytes)} ${FORMAT_NAMES[to.mimeType]}`;

export const IMAGE_SECTION_ACCEPT = SUPPORTED_MIME_TYPES.join(",");
