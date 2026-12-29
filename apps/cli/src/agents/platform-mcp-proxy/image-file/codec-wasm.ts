/**
 * The WebAssembly codec files. Source runs (dev, tests) read them from
 * node_modules; `scripts/build.mjs` replaces this module with one that embeds
 * the bytes, so the published bundle needs no codec package at runtime.
 */
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';

export const CODEC_WASM_FILES = {
  jpegDecoder: '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm',
  pngCodec: '@jsquash/png/codec/pkg/squoosh_png_bg.wasm',
  webpDecoder: '@jsquash/webp/codec/dec/webp_dec.wasm',
  webpEncoder: '@jsquash/webp/codec/enc/webp_enc.wasm',
  webpSimdEncoder: '@jsquash/webp/codec/enc/webp_enc_simd.wasm',
  resizer: '@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm',
} as const;

export type CodecWasmName = keyof typeof CODEC_WASM_FILES;

export const readCodecWasm = async (name: CodecWasmName): Promise<Uint8Array> => {
  const resolve = createRequire(__filename).resolve;
  return fs.readFile(resolve(CODEC_WASM_FILES[name]));
};
