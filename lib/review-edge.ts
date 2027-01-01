import { createHmac } from "node:crypto";
import type { ReviewPhoto } from "@/lib/photo-review-types";
import type { Photo } from "@/lib/types";

function endpoint(photo: Photo, width: number) {
  const origin = process.env.REVIEW_EDGE_ORIGIN;
  if (!origin || !/^https:\/\/[a-z0-9.-]+$/i.test(origin) || !photo.driveRevisionId ||
      !photo.driveSha256 || !/^[a-f0-9]{64}$/.test(photo.driveSha256)) return;
  return new URL(`/v1/${photo.driveSha256}/${width}`, origin);
}

// Only attach links to photos already authorized for this page.
export function withPreviewLinks(photo: Photo, admin: boolean): ReviewPhoto {
  const secret = process.env.REVIEW_EDGE_SECRET;
  if (!secret || secret.length < 32 || !endpoint(photo, 600)) return photo;
  const expires = Math.floor(Date.now() / 1000) + 300;
  function sign(width: number) {
    const url = endpoint(photo, width)!;
    const signature = createHmac("sha256", secret!).update(url.pathname + ":" + expires).digest("hex");
    return url.href + "?exp=" + expires + "&sig=" + signature;
  }
  return { ...photo, preview: { small: sign(600), large: admin ? undefined : sign(2400), expires } };
}

export function previewWriter(photo: Photo, width: number) {
  const url = endpoint(photo, width);
  const token = process.env.REVIEW_EDGE_UPLOAD_TOKEN;
  if (!url || !token || token.length < 32 || !process.env.REVIEW_EDGE_SECRET ||
      process.env.REVIEW_EDGE_SECRET.length < 32) return;
  return async (bytes: Buffer) => {
    try {
      const response = await fetch(url, {
        method: "PUT", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { Authorization: "Bearer " + token, "Content-Type": "image/webp" },
        body: new Uint8Array(bytes)
      });
      if (!response.ok) console.warn("Review preview upload", response.status);
    } catch { console.warn("Review preview storage unavailable"); }
  };
}
