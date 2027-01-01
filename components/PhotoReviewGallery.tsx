"use client";

import { ChevronLeft, ChevronRight, Download, Focus, MessageSquare, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  REVIEW_NOTE_LIMIT, REVIEW_REGION_LIMIT, hasReviewFeedback, reviewImageUrl, reviewPhotoPosition,
  type ReviewBox, type ReviewFeedback, type ReviewPage, type ReviewPhotoFeedback
} from "@/lib/photo-review-types";
import type { ReviewPhoto as Photo } from "@/lib/photo-review-types";
import { reviewRequest } from "@/components/photo-review-api";
import { useReviewPhotoGestures, type ReviewPhotoLayout } from "@/components/useReviewPhotoGestures";

type GalleryProps = {
  albumId: string;
  round: number;
  folder: string | null;
  feedbackOnly: boolean;
  feedback: ReviewFeedback;
  feedbackPhotoIds?: string[];
  admin?: boolean;
  downloadEnabled?: boolean;
  onEdit?: (id: string, feedback: ReviewPhotoFeedback) => void;
  notice?: ReactNode;
};

export function folderLabel(folder: string) {
  return folder || "Thư mục gốc";
}

export default function PhotoReviewGallery(props: GalleryProps) {
  const key = JSON.stringify([props.albumId, props.round, props.folder, props.feedbackOnly, props.admin]);
  return <ReviewGalleryPage key={key} {...props} />;
}

function ReviewGalleryPage({ albumId, round, folder, feedbackOnly, feedback, feedbackPhotoIds, admin, downloadEnabled, onEdit, notice }: GalleryProps) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [feedbackTotal, setFeedbackTotal] = useState<number>();
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [copyIndex, setCopyIndex] = useState<number | null>(null);
  const controller = useRef<AbortController | null>(null);

  async function load(offset: number, openFrom?: number) {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setLoading(true);
    setError("");
    try {
      const page = await reviewRequest<ReviewPage>(admin ? "adminPhotos" : "photos",
        { albumId, round, folder, feedbackOnly, feedbackPhotoIds, offset }, request.signal);
      if (request.signal.aborted) return;
      setPhotos((current) => offset ? [...current, ...page.photos] : page.photos);
      setTotal(page.total);
      setFeedbackTotal(page.feedbackTotal);
      if (openFrom !== undefined && page.photos.length) {
        setActiveIndex((current) => current === openFrom ? offset : current);
      }
    } catch (error) {
      if (!request.signal.aborted) setError((error as Error).message);
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    void load(0);
    return () => controller.current?.abort();
  }, []);

  const active = activeIndex === null ? null : photos[activeIndex];
  const closePhoto = () => {
    setCopyIndex(null);
    setActiveIndex(null);
  };
  function navigate(index: number, copy = false) {
    setCopyIndex(admin && copy ? index : null);
    if (index < photos.length) setActiveIndex(index);
    else if (activeIndex !== null) void load(index, activeIndex);
  }
  const previous = activeIndex !== null && activeIndex > 0 ? (copy?: boolean) => navigate(activeIndex - 1, copy) : undefined;
  const next = activeIndex === null ? undefined
    : activeIndex + 1 < photos.length || (photos.length < total && !loading)
      ? (copy?: boolean) => navigate(activeIndex + 1, copy) : undefined;
  return <>
    <p className="hint">Đang hiển thị {photos.length} / {total} ảnh</p>
    <div className="photos review-photo-grid">
      {photos.map((photo, index) => {
        const item = feedback[photo.id];
        const count = hasReviewFeedback(item) ? item.regions.length + Number(Boolean(item.note.trim())) : 0;
        return <div className="review-photo-item" key={photo.id}>
          <button type="button" className="secondary photo review-photo-tile"
            aria-label={`Mở ${photo.name}${count ? `, ${count} góp ý` : ""}`} onClick={() => setActiveIndex(index)}>
            <ReviewImage albumId={albumId} round={round} photo={photo} admin={admin} />
            <span className="caption">{photo.name}</span>
            {count > 0 && <span className="review-note-count"><MessageSquare size={14} aria-hidden="true" />{count}</span>}
          </button>
          {downloadEnabled && <a className="icon-button review-photo-download" aria-label={`Tải ảnh ${photo.name}`} title="Tải ảnh"
            target="_blank" rel="noreferrer" href={`/api/review/download?${new URLSearchParams({ albumId, round: String(round), photoId: photo.id })}`}>
            <Download size={18} aria-hidden="true" />
          </a>}
        </div>;
      })}
    </div>
    {loading && <p className="hint" role="status">Đang tải ảnh…</p>}
    {error && <div className="review-error" role="alert">{error} <button type="button" className="secondary"
      onClick={() => void load(photos.length)}>Thử lại</button></div>}
    {!loading && !error && !photos.length && <p className="empty">{feedbackOnly ? "Không có ảnh nào có góp ý." : "Thư mục này chưa có ảnh."}</p>}
    {!loading && !error && photos.length < total && <div className="load-more-action">
      <button className="secondary" type="button" onClick={() => void load(photos.length)}>Tải thêm ảnh</button>
    </div>}
    {active && activeIndex !== null && <ReviewPhotoDialog
      photoId={active.id}
      title={active.name}
      previous={previous}
      next={next}
      onClose={closePhoto}>
      <RegionEditor positionLabel={admin ? reviewPhotoPosition(activeIndex, total, feedbackOnly, feedbackTotal) : undefined}
        key={active.id} autoCopy={copyIndex === activeIndex} albumId={albumId} round={round} photo={active} admin={admin}
        previous={previous} next={next} onClose={closePhoto} feedback={feedback[active.id]} onEdit={onEdit && ((item) => onEdit(active.id, item))}
        notice={<>{notice}{error && <p className="review-error" role="alert">{error}</p>}</>} />
    </ReviewPhotoDialog>}
  </>;
}

function useImageSource(albumId: string, round: number, photo: Photo, admin: boolean | undefined,
  large: boolean, active: boolean, retry: boolean) {
  return useMemo(() => {
    if (!active) return;
    const local = reviewImageUrl(albumId, round, photo, admin, large);
    const edge = large ? photo.preview?.large : photo.preview?.small;
    if (!photo.preview || !edge) return local;
    if (retry) return local + "&fill=1";
    // Renew stale links only when a tile enters view or the user zooms.
    return photo.preview.expires * 1000 <= Date.now() + 5000 ? local + "&renew=1" : edge;
  }, [albumId, round, photo, admin, large, active, retry]);
}

function ReviewImage({ albumId, round, photo, expanded, admin, zoomed, onLoad, onError }: {
  albumId: string; round: number; photo: Photo; expanded?: boolean; admin?: boolean; zoomed?: boolean;
  onLoad?: (image: HTMLImageElement) => void; onError?: () => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  const [near, setNear] = useState(Boolean(expanded));
  const [failed, setFailed] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [detail, setDetail] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);
  const [detailFallback, setDetailFallback] = useState(false);

  useEffect(() => {
    if (near || !image.current) return;
    if (typeof IntersectionObserver === "undefined") return setNear(true);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        setNear(true);
      }
    }, { rootMargin: "220px 0px" });
    observer.observe(image.current);
    return () => observer.disconnect();
  }, [near]);

  // Keep the small image mounted while the detailed layer loads or fails.
  useEffect(() => {
    if (zoomed && !admin) setDetail(true);
  }, [zoomed, admin]);

  const small = useImageSource(albumId, round, photo, admin, false, near, fallback);
  const large = useImageSource(albumId, round, photo, admin, true, detail, detailFallback);
  if (failed) return <span className="review-photo-unavailable">Không tải được ảnh</span>;
  return <>
    <img ref={image} src={small}
      alt={near ? photo.name : ""} fetchPriority={expanded ? "high" : "auto"} decoding="async" draggable={false}
      referrerPolicy="no-referrer" onLoad={(event) => onLoad?.(event.currentTarget)}
      onError={() => {
        if (photo.preview && !fallback) return setFallback(true);
        setFailed(true);
        onError?.();
      }} />
    {detail && !detailFailed && <img style={{ position: "absolute", inset: 0, pointerEvents: "none", visibility: "hidden" }}
      src={large} alt="" decoding="async" draggable={false} referrerPolicy="no-referrer"
      onLoad={event => { event.currentTarget.style.visibility = "visible"; }}
      onError={() => {
        if (photo.preview?.large && !detailFallback) setDetailFallback(true);
        else setDetailFailed(true);
      }} />}
  </>;
}

function ReviewPhotoDialog({ photoId, title, onClose, previous, next, children }: {
  photoId: string; title: string; onClose: () => void; previous?: () => void; next?: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      element?.close();
      document.body.style.overflow = overflow;
    };
  }, []);
  useEffect(() => { dialog.current?.scrollTo(0, 0); }, [photoId]);
  useEffect(() => {
    function navigate(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select"))) return;
      const changePhoto = event.key === "ArrowLeft" ? previous : event.key === "ArrowRight" ? next : undefined;
      if (!changePhoto) return;
      event.preventDefault();
      changePhoto();
    }
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [previous, next]);

  return <dialog className="review-photo-dialog" ref={dialog} aria-label={title}
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    {children}
  </dialog>;
}

type Point = { x: number; y: number };
const emptyFeedback: ReviewPhotoFeedback = { note: "", regions: [] };

function regionBox(start: Point, end: Point): ReviewBox {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y) };
}

function regionColorStyle(number: number): React.CSSProperties {
  // The golden angle spreads neighboring region numbers around the color wheel.
  const hue = (205 + (number - 1) * 137.508) % 360;
  return { "--review-region-hue": hue } as React.CSSProperties;
}

function boxStyle(box: ReviewBox, number: number) {
  return { ...regionColorStyle(number), left: `${box.x * 100}%`, top: `${box.y * 100}%`,
    width: `${box.width * 100}%`, height: `${box.height * 100}%` };
}

const regionNumberSize = 30;

function regionNumberStyle(box: ReviewBox, view: Point & { scale: number }, layout: ReviewPhotoLayout | null): React.CSSProperties | undefined {
  if (!layout) return;
  const { viewport, image } = layout;
  const width = image.width * view.scale;
  const height = image.height * view.scale;
  const left = (viewport.width - width) / 2 + view.x + box.x * width;
  const top = (viewport.height - height) / 2 + view.y + box.y * height;
  const right = left + box.width * width;
  const bottom = top + box.height * height;
  if (right <= 0 || bottom <= 0 || left >= viewport.width || top >= viewport.height) return { visibility: "hidden" };
  const size = regionNumberSize;
  const clamp = (value: number, limit: number) => Math.max(0, Math.min(value, limit - size));
  const x = clamp(left, viewport.width);
  const y = clamp(top, viewport.height);
  const positions = [
    { space: top, x, y: top - size },
    { space: viewport.height - bottom, x, y: bottom },
    { space: viewport.width - right, x: right, y },
    { space: left, x: left - size, y }
  ];
  const position = positions.find(({ space }) => space >= size)
    ?? positions.reduce((best, candidate) => candidate.space > best.space ? candidate : best);
  return {
    left: `calc(${(position.x - left) / view.scale}px - var(--review-region-stroke) / var(--review-zoom))`,
    top: `calc(${(position.y - top) / view.scale}px - var(--review-region-stroke) / var(--review-zoom))`
  };
}

function pointerPoint(event: PointerEvent<HTMLElement>, bounds: DOMRect): Point {
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  return { x: clamp((event.clientX - bounds.left) / bounds.width),
    y: clamp((event.clientY - bounds.top) / bounds.height) };
}

export async function copyReviewPhotoName(name: string) {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 && dot < name.length - 1 ? name.slice(0, dot) : name;
  try {
    await navigator.clipboard.writeText(stem);
    return "Đã sao chép tên ảnh";
  } catch {
    return "Không thể sao chép tên ảnh";
  }
}

function CopyPhotoTitle({ name, autoCopy }: { name: string; autoCopy: boolean }) {
  const copied = useRef(false);
  useLayoutEffect(() => {
    if (!autoCopy || copied.current) return;
    copied.current = true;
    void copy();
  }, [autoCopy, name]);
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    setStatus("");
    setStatus(await copyReviewPhotoName(name));
  }

  return <>
    <h2>
      <button type="button" className="secondary review-copy-name" onClick={copy}
        title={`${name} — Sao chép tên không có đuôi`}
        aria-label={`Sao chép tên ảnh ${name} không có phần mở rộng`}>{name}</button>
    </h2>
    <span className="review-copy-status" role="status">{status}</span>
  </>;
}

function RegionEditor({ autoCopy, positionLabel, albumId, round, photo, admin, feedback = emptyFeedback, onEdit, previous, next, onClose, notice }: {
  autoCopy: boolean;
  positionLabel?: string;
  albumId: string; round: number; photo: Photo; admin?: boolean; feedback?: ReviewPhotoFeedback;
  previous?: (copy?: boolean) => void; next?: (copy?: boolean) => void; onClose: () => void;
  onEdit?: (feedback: ReviewPhotoFeedback) => void;
  notice?: ReactNode;
}) {
  const [loaded, setLoaded] = useState(false);
  const [aspect, setAspect] = useState(photo.width && photo.height ? photo.width / photo.height : 1);
  const [drawing, setDrawing] = useState(false);
  const { viewport, frame, view, layout } = useReviewPhotoGestures({ active: loaded && !drawing, zoomEnabled: !admin, previous, next });
  const [preview, setPreview] = useState<ReviewBox | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const drag = useRef<{ id: number; start: Point; bounds: DOMRect } | null>(null);
  const noteElements = useRef(new Map<number, HTMLElement>());
  const nextRegionNumber = 1 + Math.max(0, ...feedback.regions.map((region) => region.number));

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!drawing || drag.current || event.button !== 0) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = pointerPoint(event, bounds);
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, start: point, bounds };
    setPreview(regionBox(point, point));
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (current?.id === event.pointerId) setPreview(regionBox(current.start, pointerPoint(event, current.bounds)));
  }

  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setPreview(null);
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (current?.id !== event.pointerId || !onEdit) return;
    const box = regionBox(current.start, pointerPoint(event, current.bounds));
    cancel(event);
    if (box.width * current.bounds.width < 6 || box.height * current.bounds.height < 6) return;
    const number = nextRegionNumber;
    onEdit({ ...feedback, regions: [...feedback.regions, { ...box, number, note: "" }] });
    setDrawing(false);
    setSelected(number);
    requestAnimationFrame(() => {
      const note = noteElements.current.get(number);
      note?.scrollIntoView({ block: "nearest" });
      if (event.pointerType !== "touch") note?.focus({ preventScroll: true });
    });
  }

  const drawButton = <button type="button" className={drawing ? "" : "secondary"}
    aria-label={drawing ? "Hủy vẽ" : "Khoanh vùng"} aria-pressed={drawing}
    disabled={!loaded || feedback.regions.length >= REVIEW_REGION_LIMIT}
    onClick={() => setDrawing(!drawing)}>
    <Focus size={17} aria-hidden="true" />
    <span className="review-draw-label">{drawing ? "Hủy vẽ" : "Khoanh vùng"}</span>
    <span className="review-draw-short-label" aria-hidden="true">{drawing ? "Hủy" : "Khoanh"}</span>
  </button>;

  const gestureHint = admin ? null : drawing ? <p className="review-gesture-hint">Kéo trên ảnh để vẽ khung.</p>
    : loaded && <>
      <p className="review-gesture-hint review-mouse-hint">Lăn để zoom · {view.scale > 1 ? "Kéo để xem" : "Kéo ngang hoặc nhấn ← → để đổi ảnh"}</p>
      <p className="review-gesture-hint review-touch-hint">
        {view.scale > 1 ? "Kéo để xem · Chạm hai lần để thu về" : "Chụm hoặc chạm hai lần để zoom · Vuốt ngang để đổi ảnh"}
      </p>
    </>;

  return <>
    <div className="review-dialog-header">
      {admin ? <span className="review-photo-position" role="status">{positionLabel}</span> : <h2 title={photo.name}>{photo.name}</h2>}
      <div className="review-draw-toolbar">
        {onEdit && drawButton}
        <div className="review-navigation" role="group" aria-label="Chuyển ảnh">
          <button type="button" className="secondary icon-button"
            aria-label="Ảnh trước" aria-keyshortcuts="ArrowLeft" disabled={drawing || !previous} onClick={() => previous?.(true)}>
            <ChevronLeft size={20} aria-hidden="true" />
          </button>
          {admin && <CopyPhotoTitle name={photo.name} autoCopy={autoCopy} />}
          <button type="button" className="secondary icon-button"
            aria-label="Ảnh tiếp theo" aria-keyshortcuts="ArrowRight" disabled={drawing || !next} onClick={() => next?.(true)}>
            <ChevronRight size={20} aria-hidden="true" />
          </button>
        </div>
        {gestureHint && <div className="review-toolbar-hint">{gestureHint}</div>}
      </div>
      <button type="button" className="secondary review-dialog-close" onClick={onClose}>{onEdit ? "Xong" : "Đóng"}</button>
    </div>
    <div className={onEdit ? "review-editor editable" : "review-editor"}>
      <div className="review-editor-stage">
        <div className="review-image-stage">
          <div ref={viewport} className={`review-image-window${drawing ? " drawing" : view.scale > 1 ? " zoomed" : ""}`}
            style={{ "--review-aspect": aspect, "--review-zoom": view.scale,
              "--review-region-number-size": `${regionNumberSize}px` } as React.CSSProperties}>
            <div ref={frame} className="review-image-frame">
              <div className="review-image-plane" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
                <ReviewImage albumId={albumId} round={round} photo={photo} expanded admin={admin} zoomed={view.scale > 1}
                  onLoad={(image) => {
                    if (!image.naturalWidth || !image.naturalHeight) return;
                    setAspect(image.naturalWidth / image.naturalHeight);
                    setLoaded(true);
                  }} onError={() => { setLoaded(false); setDrawing(false); }} />
                {loaded && <div className={drawing ? "review-region-layer drawing" : "review-region-layer"}
                  onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={cancel}>
                  {feedback.regions.map((region) => <div key={region.number} style={boxStyle(region, region.number)}
                    className={selected === region.number ? "review-region active" : "review-region"}>
                    <button type="button" className="secondary review-region-number" disabled={drawing}
                      style={regionNumberStyle(region, view, layout)}
                      aria-label={`Xem vùng ${region.number}`}
                      onClick={() => {
                        setSelected(region.number);
                        const note = noteElements.current.get(region.number);
                        note?.scrollIntoView({ block: "nearest" });
                      }}>{region.number}</button>
                  </div>)}
                  {preview && <div className="review-region active" style={boxStyle(preview, nextRegionNumber)} />}
                </div>}
              </div>
            </div>
          </div>
        </div>
      </div>
      <aside className="review-editor-notes">
        <p className="hint review-note-folder">{folderLabel(photo.folder)}</p>
        {notice}
        {onEdit ? <label className="review-overall-note">Ghi chú cả ảnh
          <textarea rows={3} maxLength={REVIEW_NOTE_LIMIT} value={feedback.note}
            onChange={(event) => onEdit({ ...feedback, note: event.target.value })} />
        </label> : feedback.note && <div className="review-region-note"><strong>Ghi chú cả ảnh</strong><p>{feedback.note}</p></div>}
        {gestureHint && <div className="review-notes-hint">{gestureHint}</div>}
        {feedback.regions.map((region) => <div key={region.number} style={regionColorStyle(region.number)}
          className={`review-region-note review-numbered-note${selected === region.number ? " active" : ""}`}>
          <div className="review-note-heading">
            <strong className="review-note-title">Vùng {region.number}</strong>
            {onEdit && <button type="button" className="secondary icon-button" aria-label={`Xóa vùng ${region.number}`}
              onClick={() => {
                onEdit({ ...feedback, regions: feedback.regions.filter((item) => item.number !== region.number) });
                if (selected === region.number) setSelected(null);
              }}><Trash2 size={14} aria-hidden="true" /></button>}
          </div>
          {onEdit ? <textarea rows={2} maxLength={REVIEW_NOTE_LIMIT} aria-label={`Ghi chú vùng ${region.number} (tùy chọn)`}
            placeholder="Ghi chú (tùy chọn)"
            ref={(element) => { if (element) noteElements.current.set(region.number, element); else noteElements.current.delete(region.number); }}
            value={region.note}
            onFocus={() => setSelected(region.number)}
            onChange={(event) => onEdit({
              ...feedback, regions: feedback.regions.map((item) =>
                item.number === region.number ? { ...item, note: event.target.value } : item)
            })} />
            : <p ref={(element) => { if (element) noteElements.current.set(region.number, element); else noteElements.current.delete(region.number); }}>{region.note || "Chỉ khoanh vùng"}</p>}
        </div>)}
        {!onEdit && !hasReviewFeedback(feedback) && <p className="hint">Ảnh này chưa có góp ý.</p>}
      </aside>
    </div>
  </>;
}
