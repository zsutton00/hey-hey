import { ImageUploadPolicyContext } from "@hey-hey/ui-common/context";
import type { ImageUploadPolicy } from "@hey-hey/ui-common/context";
import type { ReactNode } from "react";

import { isLocalDeployment } from "./components/Homepage/landingRuntimeConfig";

// The ceiling matches the local API's image limit.
const LOCAL_IMAGE_UPLOADS: ImageUploadPolicy = {
  oversize: "reject",
  maxBytes: 50_000_000,
  hint: "Images are kept at full size.",
};

/** A local install stores images as supplied; hosted keeps the default. */
export const DeploymentImageUploads = ({
  children,
}: {
  children: ReactNode;
}) =>
  isLocalDeployment() ? (
    <ImageUploadPolicyContext.Provider value={LOCAL_IMAGE_UPLOADS}>
      {children}
    </ImageUploadPolicyContext.Provider>
  ) : (
    children
  );
