import zlib from 'node:zlib';

export interface ZipEntryMeta {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipLimits {
  maxEntries?: number;
  maxTotalUncompressedBytes?: number;
  maxSingleEntryBytes?: number;
  maxCompressionRatio?: number;
}

const DEFAULT_LIMITS: Required<ZipLimits> = {
  maxEntries: 256,
  maxTotalUncompressedBytes: 64 * 1024 * 1024, // 64 MiB
  maxSingleEntryBytes: 16 * 1024 * 1024, // 16 MiB
  maxCompressionRatio: 100,
};

function assertSafeArchivePath(entryName: string): void {
  if (!entryName || entryName.includes('\0')) {
    throw new Error(`Unsafe ZIP entry name: ${JSON.stringify(entryName)}`);
  }
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`Absolute ZIP path rejected: ${entryName}`);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error(`ZIP path traversal rejected: ${entryName}`);
    }
  }
}

export function listZipEntries(buf: Buffer, limits: ZipLimits = {}): ZipEntryMeta[] {
  const cfg = { ...DEFAULT_LIMITS, ...limits };
  if (buf.length < 22) {
    throw new Error('Buffer too small to be a valid ZIP archive');
  }

  let eocdOffset = -1;
  const searchFloor = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= searchFloor; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('ZIP End-of-Central-Directory signature not found');
  }

  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  if (entryCount > cfg.maxEntries) {
    throw new Error(`ZIP entry count ${entryCount} exceeds limit ${cfg.maxEntries}`);
  }

  let offset = buf.readUInt32LE(eocdOffset + 16);
  const entries: ZipEntryMeta[] = [];
  let totalUncompressed = 0;

  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(`Corrupt ZIP central directory header at index ${i}`);
    }
    const compressionMethod = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const fileNameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const externalAttr = buf.readUInt32LE(offset + 38);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);

    const nameEnd = offset + 46 + fileNameLen;
    if (nameEnd > buf.length) {
      throw new Error(`Truncated ZIP entry filename at index ${i}`);
    }
    const name = buf.subarray(offset + 46, nameEnd).toString('utf8');
    assertSafeArchivePath(name);

    // Reject Unix symlinks stored inside ZIP (S_IFLNK = 0o120000 in upper 16 bits)
    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Symlink ZIP entry rejected: ${name}`);
    }

    if (uncompressedSize > cfg.maxSingleEntryBytes) {
      throw new Error(`ZIP entry ${name} exceeds single-entry byte cap (${uncompressedSize})`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > cfg.maxTotalUncompressedBytes) {
      throw new Error(`ZIP total uncompressed size exceeds cap (${totalUncompressed})`);
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > cfg.maxCompressionRatio) {
      throw new Error(`ZIP bomb ratio rejected on entry ${name}`);
    }

    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    offset = nameEnd + extraLen + commentLen;
  }

  return entries;
}

export function extractZipEntry(
  buf: Buffer,
  entry: ZipEntryMeta,
  limits: ZipLimits = {},
): Buffer {
  const cfg = { ...DEFAULT_LIMITS, ...limits };
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) {
    throw new Error(`Invalid local ZIP header for ${entry.name}`);
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) {
    throw new Error(`Truncated ZIP entry payload for ${entry.name}`);
  }
  const compressed = buf.subarray(dataStart, dataEnd);

  if (entry.compressionMethod === 0) {
    if (compressed.length > cfg.maxSingleEntryBytes) {
      throw new Error(`Stored ZIP entry exceeds cap: ${entry.name}`);
    }
    return Buffer.from(compressed);
  }
  if (entry.compressionMethod === 8) {
    const out = zlib.inflateRawSync(compressed, { maxOutputLength: cfg.maxSingleEntryBytes });
    if (out.length > cfg.maxSingleEntryBytes) {
      throw new Error(`Inflated ZIP entry exceeds cap: ${entry.name}`);
    }
    return out;
  }
  throw new Error(`Unsupported ZIP compression method ${entry.compressionMethod} for ${entry.name}`);
}
