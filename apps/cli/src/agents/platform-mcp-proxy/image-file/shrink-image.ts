/**
 * Shrinks an oversized image with the same rules as the browser editor
 * (packages/ui-common/src/components/shared/imageSection.ts): lower quality
 * first, then scale both dimensions, keeping transparency. Output is WebP.
 */
import initJpegDecoder, { init as loadJpegDecoder } from '@jsquash/jpeg/decode.js';
import decodePng, { init as loadPngDecoder } from '@jsquash/png/decode.js';
import decodeWebp, { init as loadWebpDecoder } from '@jsquash/webp/decode.js';
import encodeWebp, { init as loadWebpEncoder } from '@jsquash/webp/encode.js';
import resize, { initResize } from '@jsquash/resize';
import { simd } from 'wasm-feature-detect';
import type { ImageSectionContent } from '@hey-hey/contracts/api/models';
import { readCodecWasm, type CodecWasmName } from './codec-wasm';

export type ImageMimeType = ImageSectionContent['mimeType'];

const SHRINK_QUALITIES = [85, 70, 50] as const;
const SHRINK_SCALE_STEP = 0.8;
const SHRINK_MAX_ENCODES = 12;

/** The codecs build browser `ImageData` objects, which Node does not provide. */
class NodeImageData {
  readonly colorSpace = 'srgb';

  constructor(
    readonly data: Uint8ClampedArray,
    readonly width: number,
    readonly height: number,
  ) {}
}

const compile = async (name: CodecWasmName): Promise<WebAssembly.Module> =>
  WebAssembly.compile(new Uint8Array(await readCodecWasm(name)));

let codecs: Promise<void> | null = null;

const loadCodecs = (): Promise<void> => {
  codecs ??= (async () => {
    Object.assign(globalThis, { ImageData: globalThis.ImageData ?? NodeImageData });
    await loadJpegDecoder(await compile('jpegDecoder'));
    await loadPngDecoder(await compile('pngCodec'));
    await loadWebpDecoder(await compile('webpDecoder'));
    await loadWebpEncoder(await compile((await simd()) ? 'webpSimdEncoder' : 'webpEncoder'));
    await initResize(await compile('resizer'));
  })().catch((error: unknown) => {
    codecs = null;
    throw error;
  });
  return codecs;
};

const decode = (bytes: ArrayBuffer, mimeType: ImageMimeType) => {
  switch (mimeType) {
    case 'image/jpeg':
      // Applies the camera's recorded rotation, as the browser does.
      return initJpegDecoder(bytes, { preserveOrientation: true });
    case 'image/png':
      return decodePng(bytes);
    case 'image/webp':
      return decodeWebp(bytes);
  }
};

/**
 * Returns WebP bytes no larger than `maxBytes`, or null when the attempts run
 * out. Throws when the image cannot be decoded, such as an animated WebP.
 */
export const shrinkImage = async (
  source: Uint8Array,
  mimeType: ImageMimeType,
  maxBytes: number,
): Promise<Uint8Array | null> => {
  await loadCodecs();
  const bitmap = await decode(new Uint8Array(source).buffer, mimeType);
  const { width, height } = bitmap;

  let scale = 1;
  let encodes = 0;
  while (encodes < SHRINK_MAX_ENCODES) {
    const scaled =
      scale === 1
        ? bitmap
        : await resize(bitmap, {
            width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale)),
          });
    for (const quality of SHRINK_QUALITIES) {
      if (encodes >= SHRINK_MAX_ENCODES) {
        break;
      }
      encodes += 1;
      const encoded = await encodeWebp(scaled, { quality });
      if (encoded.byteLength <= maxBytes) {
        return new Uint8Array(encoded);
      }
    }
    scale *= SHRINK_SCALE_STEP;
  }
  return null;
};
