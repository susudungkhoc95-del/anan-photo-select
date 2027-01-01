import type { FolderStat, Photo } from "@/lib/types";

export type ReviewBox = { x: number; y: number; width: number; height: number };
export type ReviewRegion = ReviewBox & { number: number; note: string };
export type ReviewPhotoFeedback = { note: string; regions: ReviewRegion[] };
export type ReviewFeedback = Record<string, ReviewPhotoFeedback>;

export type ReviewAlbum = {
  id: string;
  title: string;
  createdAt: string;
  downloadEnabled?: boolean;
};

export type ReviewRoundSummary = {
  number: number;
  photoCount: number;
  feedbackCount: number;
  submittedAt: string | null;
  outcome: "changes" | "approved" | null;
  folderUrl: string;
  sheetUrl?: string;
};

export type ReviewRound = Omit<ReviewRoundSummary, "folderUrl"> & {
  folders: FolderStat[];
  revision: string;
  feedback: ReviewFeedback;
};

export type ReviewPhoto = Photo & { preview?: { small: string; large?: string; expires: number } };
export type ReviewPage = { photos: ReviewPhoto[]; total: number; feedbackTotal?: number };

export function reviewImageUrl(albumId: string, round: number, photo: Photo, admin = false, large = false) {
  const query = new URLSearchParams({ albumId, round: String(round), photoId: photo.id });
  if (admin) query.set("admin", "1");
  if (large) query.set("large", "1");
  if (photo.driveRevisionId) query.set("v", photo.driveRevisionId);
  return `/api/review/image?${query}`;
}

export function reviewPhotoPosition(index: number, total: number, feedbackOnly: boolean, feedbackTotal?: number) {
  const position = `Ảnh ${index + 1}/${total}`;
  if (feedbackOnly) return `${position} có ghi chú`;
  return feedbackTotal === undefined ? position : `${position} · ${feedbackTotal} ảnh có ghi chú`;
}

export const REVIEW_NOTE_LIMIT = 1000;
export const REVIEW_REGION_LIMIT = 30;

export function hasReviewFeedback(feedback?: ReviewPhotoFeedback) {
  return Boolean(feedback && (feedback.note.trim() || feedback.regions.length));
}
