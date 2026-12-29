import { createContext } from "react";

export interface ImageUploadPolicy {
  /** What happens to a file over `maxBytes`. */
  oversize: "shrink" | "reject";
  maxBytes: number;
  hint: string;
}

/** Hosted behaviour; an install that keeps images at full size provides its own. */
export const HOSTED_IMAGE_UPLOAD_POLICY: ImageUploadPolicy = {
  oversize: "shrink",
  maxBytes: 1_000_000,
  hint: "Images over 1 MB are shrunk to fit.",
};

export const ImageUploadPolicyContext = createContext(
  HOSTED_IMAGE_UPLOAD_POLICY,
);
