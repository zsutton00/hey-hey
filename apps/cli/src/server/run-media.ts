import fs from 'node:fs/promises';
import path from 'node:path';
import { TestReportMediaType } from '@hey-hey/contracts/api/models';

interface RunMediaFormat {
  mediaType: TestReportMediaType;
  extensions: readonly string[];
  /** Whether a file's leading bytes are this format, so a renamed file is never served as one. */
  matches: (header: Buffer) => boolean;
}

const HEADER_BYTES = 12;
const ascii = (header: Buffer, start: number, end: number) => header.toString('latin1', start, end);

/** The images and videos a browser can show in place. */
const RUN_MEDIA_FORMATS: readonly RunMediaFormat[] = [
  {
    mediaType: TestReportMediaType.ImagePng,
    extensions: ['.png'],
    matches: (header) => ascii(header, 0, 8) === '\x89PNG\r\n\x1a\n',
  },
  {
    mediaType: TestReportMediaType.ImageJpeg,
    extensions: ['.jpg', '.jpeg'],
    matches: (header) => ascii(header, 0, 3) === '\xff\xd8\xff',
  },
  {
    mediaType: TestReportMediaType.ImageWebp,
    extensions: ['.webp'],
    matches: (header) => ascii(header, 0, 4) === 'RIFF' && ascii(header, 8, 12) === 'WEBP',
  },
  {
    mediaType: TestReportMediaType.ImageGif,
    extensions: ['.gif'],
    matches: (header) => ascii(header, 0, 4) === 'GIF8',
  },
  {
    mediaType: TestReportMediaType.VideoMp4,
    extensions: ['.mp4', '.m4v'],
    matches: (header) => ascii(header, 4, 8) === 'ftyp',
  },
  {
    mediaType: TestReportMediaType.VideoWebm,
    extensions: ['.webm'],
    matches: (header) => ascii(header, 0, 4) === '\x1a\x45\xdf\xa3',
  },
];

/** The media type a file's name claims, or null when it is not a supported image or video. */
export const runMediaTypeOfName = (fileName: string): TestReportMediaType | null => {
  const extension = path.extname(fileName).toLowerCase();
  return (
    RUN_MEDIA_FORMATS.find(({ extensions }) => extensions.includes(extension))?.mediaType ?? null
  );
};

/** The media type a file's content has, read from its first bytes only. */
export const readRunMediaType = async (filePath: string): Promise<TestReportMediaType | null> => {
  const file = await fs.open(filePath, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(HEADER_BYTES), 0, HEADER_BYTES, 0);
    const header = buffer.subarray(0, bytesRead);
    return RUN_MEDIA_FORMATS.find(({ matches }) => matches(header))?.mediaType ?? null;
  } finally {
    await file.close();
  }
};
