import { isLocalApplication } from '../../deployment-environment';

export interface ImageSizeLimits {
  /** Largest decoded image an image section accepts. */
  maxImageBytes: number;
  /** Largest JSON request body, which carries images base64 encoded. */
  jsonBodyLimit: string;
  /** The same for the MCP endpoint, where one proposal can carry several images. */
  mcpJsonBodyLimit: string;
}

export const HOSTED_IMAGE_SIZE_LIMITS: ImageSizeLimits = {
  maxImageBytes: 1_000_000,
  // Fits one image once base64 encoded (~1.34 MB) plus its envelope.
  jsonBodyLimit: '2mb',
  mcpJsonBodyLimit: '8mb',
};

/** A local install keeps images as supplied, up to what one request can carry. */
export const LOCAL_IMAGE_SIZE_LIMITS: ImageSizeLimits = {
  maxImageBytes: 50_000_000,
  jsonBodyLimit: '100mb',
  mcpJsonBodyLimit: '100mb',
};

export const imageSizeLimits = (): ImageSizeLimits =>
  isLocalApplication() ? LOCAL_IMAGE_SIZE_LIMITS : HOSTED_IMAGE_SIZE_LIMITS;
