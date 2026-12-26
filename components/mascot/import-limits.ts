/** The single-file limit applies only to files expanded from a ZIP archive. */
export const MIB = 1024 * 1024;
export const MAX_ZIP_ENTRIES = 2048;
export const MAX_ZIP_ENTRY_BYTES = 128 * MIB;
export const MAX_MODEL_IMPORT_BYTES = 512 * MIB;

/** Keep a one-byte overflow visible even when the MiB value rounds to the limit. */
export function formatImportSize(bytes: number): string {
  if (bytes < MIB) return `${bytes} B`;
  const size = bytes / MIB;
  return `${Number.isInteger(size) ? size : size.toFixed(2)} MiB (${bytes} B)`;
}
