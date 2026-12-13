export function readableBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  // The unit was chosen from the raw byte count before the figure was rounded, so a database or WAL just
  // under a mebibyte read "1024.0 KiB" while the next single byte read "1.0 MiB". Step up when the rounded
  // figure reaches the next unit, the rule formatTokenCount follows for 999,999 -> "1000K".
  if (Number((bytes / 1024).toFixed(1)) < 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (Number((bytes / (1024 * 1024)).toFixed(1)) < 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}
