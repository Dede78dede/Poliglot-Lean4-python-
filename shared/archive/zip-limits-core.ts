export const ZIP_LIMITS = Object.freeze({
  MAX_TOTAL_UNCOMPRESSED_BYTES_GITHUB: 209_715_200, // 200 MiB
  MAX_TOTAL_UNCOMPRESSED_BYTES_MANUAL: 52_428_800, // 50 MiB
  MAX_TOTAL_UNCOMPRESSED_BYTES: 52_428_800, // 50 MiB default
  MAX_FILE_UNCOMPRESSED_BYTES: 5_242_880, // 5 MiB
  MAX_FILES: 500,
  MAX_COMPRESSION_RATIO: 100,
  MAX_PATH_DEPTH: 20,
  MAX_SYMLINKS: 0,
  MAX_NESTED_DEPTH: 1, // ZIP inside ZIP: reject
  ALLOWED_EXTENSIONS: Object.freeze([
    '.py',
    '.lean',
    '.toml',
    '.json',
    '.md',
    '.txt',
    '.lakefile',
    '.leanfile',
    '.tex',
    '.bib',
    '.pdf',
    '.yml',
    '.yaml',
    '.yjs',
    '.polyglot',
  ]),
} as const);

export type ZipLimits = typeof ZIP_LIMITS;
