import { isAdmin } from "@/lib/auth";
import { assertReviewPhoto, getReviewAlbum } from "@/lib/photo-review";
import { reviewPreview } from "@/lib/review-preview";

export const runtime = "nodejs";
export const maxDuration = 60;

const noStore = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  try {
    const admin = query.get("admin") === "1";
    if (admin && !await isAdmin()) return new Response(null, { status: 403, headers: noStore });
    const album = await getReviewAlbum(query.get("albumId"));
    const photo = await assertReviewPhoto(album.id, Number(query.get("round")),
      query.get("photoId") || "", admin);
    const version = query.get("v");
    if (version !== null && version !== photo.driveRevisionId) {
      return new Response(null, { status: 404, headers: noStore });
    }
    const preview = await reviewPreview(photo, query.get("large") === "1" ? 2400 : 600, request.signal);
    return new Response(new Uint8Array(preview.bytes), {
      headers: {
        "Content-Type": preview.type,
        "Cache-Control": version && preview.processed ? "private, max-age=300, must-revalidate" : noStore["Cache-Control"],
        "Vary": "Cookie",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch {
    return new Response(null, { status: 404, headers: noStore });
  }
}
