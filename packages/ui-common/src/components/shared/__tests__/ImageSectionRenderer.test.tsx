import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageUploadPolicyContext } from "../../../contexts/ImageUploadPolicyContext";
import { ImageSectionRenderer } from "../ImageSectionRenderer";
import {
  IMAGE_SECTION_MAX_BYTES,
  IMAGE_SECTION_SCHEMA_REF,
  describeImageShrink,
  encodeImageFile,
  isImageSectionDefinition,
  readImageSection,
} from "../imageSection";

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01,
]);
const PNG_BASE64 = btoa(String.fromCharCode(...PNG_BYTES));
const STORED = JSON.stringify({ mimeType: "image/png", data: PNG_BASE64 });

const file = (bytes: Uint8Array, type: string, name = "image") =>
  new File([bytes], name, { type });

describe("imageSection", () => {
  it("selects image rendering from kind and schemaRef, not type key", () => {
    expect(
      isImageSectionDefinition({
        kind: "json",
        schemaRef: IMAGE_SECTION_SCHEMA_REF,
      }),
    ).toBe(true);
    expect(isImageSectionDefinition({ kind: "json" })).toBe(false);
    expect(
      isImageSectionDefinition({
        kind: "markdown",
        schemaRef: IMAGE_SECTION_SCHEMA_REF,
      }),
    ).toBe(false);
  });

  it("reads absent, stored JSON text, proposed objects, and invalid values", () => {
    expect(readImageSection("")).toEqual({ status: "absent" });
    expect(readImageSection(undefined)).toEqual({ status: "absent" });
    expect(readImageSection(STORED).status).toBe("valid");
    expect(
      readImageSection({ mimeType: "image/png", data: PNG_BASE64 }).status,
    ).toBe("valid");
    expect(readImageSection("{nope").status).toBe("invalid");
    expect(
      readImageSection({ mimeType: "image/gif", data: PNG_BASE64 }).status,
    ).toBe("invalid");
  });

  it("encodes a valid file without altering its bytes", async () => {
    const result = await encodeImageFile(file(PNG_BYTES, "image/png"));
    expect(result).toEqual({
      status: "ok",
      image: { mimeType: "image/png", data: PNG_BASE64 },
    });
  });

  it("rejects unsupported and mislabelled files", async () => {
    expect(
      (
        await encodeImageFile(
          file(new Uint8Array([0x47, 0x49, 0x46]), "image/gif"),
        )
      ).status,
    ).toBe("error");
    expect((await encodeImageFile(file(PNG_BYTES, "image/jpeg"))).status).toBe(
      "error",
    );
  });
});

const SIGNATURES: Record<string, number[]> = {
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/jpeg": [0xff, 0xd8, 0xff],
  "image/webp": [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
};

const encodedBlob = (type: string, size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set(SIGNATURES[type]);
  return new Blob([bytes], { type });
};

interface FakeBrowser {
  width: number;
  height: number;
  transparent: boolean;
  webp: boolean;
  /** Encoded size for a canvas of the given pixel count and quality. */
  size: (pixels: number, type: string, quality: number | undefined) => number;
}

const encodes: {
  type: string;
  width: number;
  height: number;
  quality?: number;
}[] = [];

/** Stubs only the browser image boundary: decode, canvas pixels, encode. */
const stubBrowserImages = (browser: FakeBrowser) => {
  encodes.length = 0;
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({
      width: browser.width,
      height: browser.height,
      close: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      constructor(
        private readonly width: number,
        private readonly height: number,
      ) {}
      getContext() {
        const { width, height } = this;
        return {
          drawImage: vi.fn(),
          getImageData: () => {
            const data = new Uint8ClampedArray(width * height * 4).fill(255);
            if (browser.transparent) data[3] = 0;
            return { data };
          },
        };
      }
      async convertToBlob({
        type,
        quality,
      }: {
        type: string;
        quality?: number;
      }) {
        const produced =
          type === "image/webp" && !browser.webp ? "image/png" : type;
        if (this.width > 1) {
          encodes.push({
            type: produced,
            width: this.width,
            height: this.height,
            quality,
          });
        }
        return encodedBlob(
          produced,
          browser.size(this.width * this.height, produced, quality),
        );
      }
    },
  );
};

const oversizedPng = () => {
  const bytes = new Uint8Array(3_200_000);
  bytes.set(SIGNATURES["image/png"]);
  return file(bytes, "image/png", "screenshot.png");
};

// 40×30 = 1,200 px. Lossy output only fits at the lowest quality; PNG only
// fits after one 0.8 scale step (32×24).
const sizeModel = (
  pixels: number,
  type: string,
  quality: number | undefined,
) =>
  type === "image/png"
    ? pixels * 1_000
    : Math.round(pixels * 1_500 * (quality ?? 1));

describe("encodeImageFile shrinking", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shrinks an oversized opaque image to WebP, lowering quality first", async () => {
    stubBrowserImages({
      width: 40,
      height: 30,
      transparent: false,
      webp: true,
      size: sizeModel,
    });

    const result = await encodeImageFile(oversizedPng());

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.image.mimeType).toBe("image/webp");
    expect(result.shrunk).toEqual({
      from: { bytes: 3_200_000, mimeType: "image/png" },
      to: { bytes: 900_000, mimeType: "image/webp" },
    });
    expect(encodes.map(({ quality }) => quality)).toEqual([0.85, 0.7, 0.5]);
    expect(describeImageShrink(result.shrunk!)).toBe(
      "Shrunk from 3.2 MB PNG to 900 KB WebP",
    );
  });

  it("uses JPEG for an opaque image when the browser returns PNG for WebP", async () => {
    stubBrowserImages({
      width: 40,
      height: 30,
      transparent: false,
      webp: false,
      size: sizeModel,
    });

    const result = await encodeImageFile(oversizedPng());

    expect(result.status === "ok" && result.image.mimeType).toBe("image/jpeg");
  });

  it("keeps a transparent image as WebP when supported, never JPEG", async () => {
    stubBrowserImages({
      width: 40,
      height: 30,
      transparent: true,
      webp: true,
      size: sizeModel,
    });

    const result = await encodeImageFile(oversizedPng());

    expect(result.status === "ok" && result.image.mimeType).toBe("image/webp");
    expect(encodes.some(({ type }) => type === "image/jpeg")).toBe(false);
  });

  it("falls back to downscaled PNG for a transparent image without WebP", async () => {
    stubBrowserImages({
      width: 40,
      height: 30,
      transparent: true,
      webp: false,
      size: sizeModel,
    });

    const result = await encodeImageFile(oversizedPng());

    expect(result.status === "ok" && result.image.mimeType).toBe("image/png");
    expect(encodes.some(({ type }) => type === "image/jpeg")).toBe(false);
    const last = encodes[encodes.length - 1];
    expect([last.width, last.height]).toEqual([32, 24]);
  });

  it("returns an error when nothing fits under the limit", async () => {
    stubBrowserImages({
      width: 40,
      height: 30,
      transparent: false,
      webp: true,
      size: () => IMAGE_SECTION_MAX_BYTES + 1,
    });

    const result = await encodeImageFile(oversizedPng());

    expect(result.status).toBe("error");
    expect(encodes.length).toBeLessThanOrEqual(12);
  });

  it("shows what happened after shrinking an upload", async () => {
    stubBrowserImages({
      width: 40,
      height: 30,
      transparent: false,
      webp: true,
      size: sizeModel,
    });
    const onChange = vi.fn();
    render(
      <ImageSectionRenderer
        content=""
        label="Screenshot"
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByTestId("image-section-file-input"), {
      target: { files: [oversizedPng()] },
    });

    expect(await screen.findByTestId("image-section-shrunk")).toHaveTextContent(
      "Shrunk from 3.2 MB PNG to 900 KB WebP",
    );
    expect(JSON.parse(onChange.mock.calls[0][0]).mimeType).toBe("image/webp");
  });
});

describe("ImageSectionRenderer", () => {
  it("shows an Upload control and drop target when the section is absent", () => {
    render(
      <ImageSectionRenderer content="" label="Screenshot" onChange={vi.fn()} />,
    );
    expect(screen.getByTestId("image-section-dropzone")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload" })).toBeInTheDocument();
  });

  it("emits canonical JSON when a valid file is uploaded", async () => {
    const onChange = vi.fn();
    render(
      <ImageSectionRenderer
        content=""
        label="Screenshot"
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByTestId("image-section-file-input"), {
      target: { files: [file(PNG_BYTES, "image/png")] },
    });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(STORED));
  });

  it("keeps existing content and explains the failure for an invalid file", async () => {
    const onChange = vi.fn();
    render(
      <ImageSectionRenderer
        content={STORED}
        label="Screenshot"
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByTestId("image-section-file-input"), {
      target: { files: [file(new Uint8Array([1, 2, 3]), "image/png")] },
    });
    expect(await screen.findByTestId("image-section-error")).toHaveTextContent(
      "PNG, JPEG, or WebP",
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("image-section-preview")).toBeInTheDocument();
  });

  it("offers Replace and Remove for a populated section; Remove returns absence", () => {
    const onChange = vi.fn();
    render(
      <ImageSectionRenderer
        content={STORED}
        label="Screenshot"
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("button", { name: "Replace" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("renders read-only without editing controls or base64 text", () => {
    render(<ImageSectionRenderer content={STORED} label="Screenshot" />);
    expect(screen.getByTestId("image-section-preview")).toHaveAttribute(
      "alt",
      "Screenshot",
    );
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByText(PNG_BASE64)).toBeNull();
  });
});

describe("an install that keeps images at full size", () => {
  const onChange = vi.fn();

  const Editor = () => {
    const [content, setContent] = useState("");
    return (
      <ImageUploadPolicyContext.Provider
        value={{
          oversize: "reject",
          maxBytes: 6_000_000,
          hint: "Images are kept at full size.",
        }}
      >
        <ImageSectionRenderer
          content={content}
          label="Screenshot"
          onChange={(next) => {
            onChange(next);
            setContent(next);
          }}
        />
      </ImageUploadPolicyContext.Provider>
    );
  };

  const upload = (bytes: number) => {
    const content = new Uint8Array(bytes).fill(1);
    content.set(SIGNATURES["image/png"]);
    fireEvent.change(screen.getByTestId("image-section-file-input"), {
      target: { files: [file(content, "image/png")] },
    });
    return content;
  };

  afterEach(() => onChange.mockClear());

  it("emits a large image byte for byte and says it is large", async () => {
    render(<Editor />);

    const bytes = upload(5_000_000);

    expect(
      await screen.findByTestId("image-section-large", {}, { timeout: 10_000 }),
    ).toHaveTextContent("Large image (5.0 MB)");
    const stored = JSON.parse(onChange.mock.calls[0][0]);
    // Compared as a boolean so a failure never prints megabytes of base64.
    expect(stored.data === Buffer.from(bytes).toString("base64")).toBe(true);
  });

  it("refuses an image over the ceiling", async () => {
    render(<Editor />);

    upload(6_100_000);

    expect(
      await screen.findByTestId("image-section-error", {}, { timeout: 10_000 }),
    ).toHaveTextContent("This image is 6.1 MB. Choose one up to 6.0 MB.");
    expect(onChange).not.toHaveBeenCalled();
  });
});
