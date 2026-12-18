/** Browser export is deliberately separate from encryption. Call sharing and
 * downloading directly from a fresh user gesture with an already sealed file. */
export function makeBackupFile(blob: Blob, now = new Date()): File {
  return new File([blob], `PAKSAP-backup-${now.toISOString().replace(/[:.]/g, '-')}.paksap`, {
    type: 'application/octet-stream',
  });
}

export function canShareBackup(file: File, target: Navigator = navigator): boolean {
  try {
    return typeof target.share === 'function' && target.canShare?.({ files: [file] }) === true;
  } catch {
    return false;
  }
}

export type BackupShareResult = 'shared' | 'cancelled' | 'download-instead';
export async function sharePreparedBackup(file: File, target: Navigator = navigator): Promise<BackupShareResult> {
  if (!canShareBackup(file, target)) return 'download-instead';
  try {
    // No encryption, picker, or other await before share: it requires transient activation.
    await target.share({ files: [file], title: 'Encrypted PAKSAP backup' });
    return 'shared';
  } catch (error) {
    return error instanceof DOMException && error.name === 'AbortError' ? 'cancelled' : 'download-instead';
  }
}

export function downloadPreparedBackup(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    // Let the browser finish acquiring the file before releasing its object URL.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
