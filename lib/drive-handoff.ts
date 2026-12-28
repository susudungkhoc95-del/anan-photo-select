/** Only Google Drive folder URLs can be sent to DP drive. */
export function dpDriveDownloadUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "drive.google.com" || url.username || url.password || url.port) return null;
    const match = url.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{10,128})\/?$/);
    if (!match) return null;
    return `dpdrive://download?folder=${encodeURIComponent(match[1])}`;
  } catch { return null; }
}

const sessionCounts = new Map<string, number>();

// DP Drive doesn't report completion, so count requests sent to the app.
export function rawDownloadCount(url: string, record = false): number {
  const key = "workflow:raw-downloads:" + url;
  let count = sessionCounts.get(key) ?? 0;
  try {
    const saved = Number(window.localStorage.getItem(key));
    if (Number.isSafeInteger(saved) && saved >= 0) count = Math.max(count, saved);
  } catch { /* Storage may be disabled. */ }
  if (record) {
    count++;
    try {
      window.localStorage.setItem(key, String(count));
    } catch {
      sessionCounts.set(key, count);
    }
  }
  return count;
}
