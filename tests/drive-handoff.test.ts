import { describe, expect, it, vi } from "vitest";
import { dpDriveDownloadUrl, rawDownloadCount } from "@/lib/drive-handoff";

describe("DP drive link", () => {
  it("accepts standard and account-specific Drive folder links", () => {
    expect(dpDriveDownloadUrl("https://drive.google.com/drive/folders/abcDEF_123-456?usp=sharing")).toBe("dpdrive://download?folder=abcDEF_123-456");
    expect(dpDriveDownloadUrl("https://drive.google.com/drive/u/0/folders/abcDEF_123-456")).toBe("dpdrive://download?folder=abcDEF_123-456");
  });
  it("rejects external hosts, files and invalid links", () => {
    for (const link of ["https://drive.google.com.evil.test/drive/folders/abcDEF_123-456", "http://drive.google.com/drive/folders/abcDEF_123-456", "https://drive.google.com/file/d/abcDEF_123-456", "broken"]) expect(dpDriveDownloadUrl(link)).toBeNull();
  });
});

it("remembers RAW requests per folder across page loads", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value)
  } });
  try {
    expect(rawDownloadCount("folder-a")).toBe(0);
    expect(rawDownloadCount("folder-a", true)).toBe(1);
    vi.resetModules();
    const reloaded = await import("@/lib/drive-handoff");
    expect(reloaded.rawDownloadCount("folder-a")).toBe(1);
    expect(reloaded.rawDownloadCount("folder-a", true)).toBe(2);
    expect(reloaded.rawDownloadCount("folder-b")).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
