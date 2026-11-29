"use client";

import { Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import PhotoReviewGallery, { folderLabel } from "@/components/PhotoReviewGallery";
import { ReviewRequestError, reviewRequest } from "@/components/photo-review-api";
import {
  hasReviewFeedback, type ReviewAlbum, type ReviewFeedback, type ReviewPhotoFeedback, type ReviewRound
} from "@/lib/photo-review-types";

type ReviewData = { album: ReviewAlbum; round: ReviewRound };
type LocalDraft = { revision: string; feedback: ReviewFeedback; amendment?: boolean };

export default function PhotoReviewClient({ albumId }: { albumId: string }) {
  const [data, setData] = useState<ReviewData | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void reviewRequest<ReviewData>("client", { albumId }, controller.signal)
      .then(setData).catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [albumId, attempt]);

  if (error) return <main className="client-page client-error">
    <h1>Không mở được album</h1><p>{error}</p>
    <button className="secondary" type="button" onClick={() => setAttempt((value) => value + 1)}>Thử lại</button>
  </main>;
  if (!data) return <div className="page-loader client-page-loader"><span className="spinner" /> Đang mở album duyệt…</div>;
  return <ClientRound key={data.round.number} album={data.album} initialRound={data.round} />;
}

function readLocalDraft(key: string): LocalDraft | null {
  try { return JSON.parse(localStorage.getItem(key) || "null") as LocalDraft | null; }
  catch { return null; }
}

function writeLocalDraft(key: string, value: LocalDraft | null) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function ClientRound({ album, initialRound }: { album: ReviewAlbum; initialRound: ReviewRound }) {
  const { number } = initialRound;
  const [round, setRound] = useState(initialRound);
  const [feedback, setFeedback] = useState(initialRound.feedback);
  const [folder, setFolder] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [amending, setAmending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [recovery, setRecovery] = useState<ReviewFeedback | null>(null);
  const [downloadEnabled, setDownloadEnabled] = useState(album.downloadEnabled === true);
  const pending = useRef<ReviewFeedback | null>(null);
  const revision = useRef(initialRound.revision);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const submissionId = useRef("");
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const key = `anan-review:${album.id}:${number}`;

  useEffect(() => {
    const controller = new AbortController();
    let checking = false;
    async function syncDownload() {
      if (document.hidden || checking) return;
      checking = true;
      try {
        const { enabled } = await reviewRequest<{ enabled: boolean }>("downloadStatus", { albumId: album.id }, controller.signal);
        if (!controller.signal.aborted) setDownloadEnabled(enabled === true);
      } catch (error) {
        if (error instanceof ReviewRequestError && error.status === 404) setDownloadEnabled(false);
      } finally {
        checking = false;
      }
    }
    const timer = window.setInterval(syncDownload, 15_000);
    document.addEventListener("visibilitychange", syncDownload);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", syncDownload);
    };
  }, [album.id]);

  useEffect(() => {
    const saved = readLocalDraft(key);
    if (!saved?.feedback) return;
    if (Boolean(initialRound.submittedAt) !== Boolean(saved.amendment)) {
      writeLocalDraft(key, null);
      return;
    }
    setAmending(Boolean(saved.amendment));
    if (saved.revision === initialRound.revision) {
      pending.current = saved.feedback;
      setFeedback(saved.feedback);
    } else {
      setRecovery(saved.feedback);
    }
  }, [initialRound, key]);

  function queue(next: ReviewFeedback) {
    pending.current = next;
    submissionId.current = "";
    const stored = writeLocalDraft(key, { revision: revision.current, feedback: next, amendment: amending });
    setFeedback(next);
    if (!conflict) {
      setStatus(!amending ? "Đang lưu nháp…" : stored ? "Đã lưu nháp trên thiết bị này." : "Hãy gửi bản cập nhật trước khi đóng trang.");
      setError("");
    }
  }

  function edit(id: string, item: ReviewPhotoFeedback) {
    const next = { ...(pending.current || feedback) };
    if (item.note || item.regions.length) next[id] = item;
    else delete next[id];
    queue(next);
  }

  function flush(): Promise<boolean> {
    if (inFlight.current) return inFlight.current;
    if (!pending.current) return Promise.resolve(true);
    const request = (async () => {
      setStatus("Đang lưu nháp…");
      try {
        while (pending.current) {
          const draft = pending.current;
          const saved = await reviewRequest<ReviewRound>("draft", {
            albumId: album.id, round: number, revision: revision.current, feedback: draft
          });
          revision.current = saved.revision;
          if (pending.current === draft) pending.current = null;
          writeLocalDraft(key, pending.current && { revision: revision.current, feedback: pending.current });
        }
        setStatus("Đã lưu nháp");
        return true;
      } catch (error) {
        setStatus("");
        setConflict(error instanceof ReviewRequestError && error.status === 409);
        setError((error as Error).message);
        return false;
      } finally {
        inFlight.current = null;
      }
    })();
    inFlight.current = request;
    return request;
  }

  useEffect(() => {
    if (!pending.current || conflict || recovery || round.submittedAt) return;
    const timeout = window.setTimeout(() => void flush(), 650);
    return () => window.clearTimeout(timeout);
  }, [feedback, conflict, recovery, round.submittedAt]);

  useEffect(() => {
    if (reviewing) reviewHeading.current?.focus();
  }, [reviewing]);

  const count = Object.values(feedback).filter(hasReviewFeedback).length;
  const incomplete = Object.values(feedback).some((item) => item.regions.some((region) => !region.note.trim()));
  const locked = Boolean(round.submittedAt) && !amending;
  const editable = !locked && !reviewing && !busy && !recovery;
  const canSubmit = amending ? pending.current !== null : count > 0;
  const saveError = error && <div className="review-error" role="alert">
    <p>{error}</p>
    {conflict ? <button className="secondary" type="button" onClick={() => location.reload()}>Tải lại trang</button>
      : pending.current && !amending && <button className="secondary" type="button" onClick={() => { setError(""); void flush(); }}>Thử lưu lại</button>}
  </div>;

  function cancelAmendment() {
    pending.current = null;
    submissionId.current = "";
    writeLocalDraft(key, null);
    if (conflict) {
      location.reload();
      return;
    }
    setFeedback(round.feedback);
    setAmending(false);
    setReviewing(false);
    setRecovery(null);
    setError("");
    setStatus("");
  }

  async function prepare() {
    if (!canSubmit || conflict) return;
    if (incomplete) {
      setError("Hãy điền ghi chú cho tất cả vùng đã khoanh trước khi gửi.");
      window.scrollTo(0, 0);
      return;
    }
    setError("");
    setBusy(true);
    if (amending || await flush()) setReviewing(true);
    setBusy(false);
  }

  async function submit() {
    setBusy(true);
    setError("");
    submissionId.current ||= crypto.randomUUID();
    try {
      const saved = await reviewRequest<ReviewRound>("submit", {
        albumId: album.id, round: number, revision: revision.current, feedback,
        submissionId: submissionId.current, outcome: count ? "changes" : "approved", amend: amending
      });
      revision.current = saved.revision;
      pending.current = null;
      submissionId.current = "";
      setRound(saved);
      setFeedback(saved.feedback);
      setAmending(false);
      setReviewing(false);
      window.scrollTo(0, 0);
      writeLocalDraft(key, null);
      setStatus("");
    } catch (error) {
      setConflict(error instanceof ReviewRequestError && error.status === 409);
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function chooseFolder(name: string | null) {
    setFolder(name);
    window.scrollTo(0, 0);
  }

  return <main className={`client-page photo-review-client${locked ? "" : " review-has-submit"}`}>
    <div className="studio-banner"><span>ANAN Studio</span></div>
    {!reviewing && <div className="toolbar review-folder-toolbar">
      <div className="toolbar-inner">
        <div className="review-folder-buttons" role="group" aria-label="Lọc ảnh theo thư mục">
          <button type="button" className="secondary" aria-pressed={folder === null}
            onClick={() => chooseFolder(null)}>Tất cả ảnh</button>
          {round.folders.map(({ name }) => <button type="button" className="secondary" key={name}
            aria-pressed={folder === name} onClick={() => chooseFolder(name)}>{folderLabel(name)}</button>)}
        </div>
      </div>
    </div>}
    <section className="gallery-shell shell">
      <div className="client-head">
        <div className="client-title">
          <p className="hint">Duyệt ảnh sửa · Vòng {number}</p>
          <h1>{album.title}</h1>
          {!locked && !reviewing && <p className="hint">Mở ảnh để khoanh vùng hoặc ghi chú chỉnh sửa.</p>}
        </div>
      </div>
      {locked && <>
        <p className="success-banner" role="status">{round.outcome === "approved"
          ? "Bạn đã duyệt bộ ảnh này." : `Studio đã nhận phản hồi cho ${round.feedbackCount} ảnh.`}</p>
        <button type="button" className="secondary" onClick={() => setAmending(true)}>Chỉnh sửa phản hồi đã gửi</button>
      </>}
      {amending && !reviewing && <div className="review-actions">
        <p className="hint">Studio sẽ nhận nội dung mới sau khi bạn xác nhận gửi.</p>
        <button type="button" className="secondary" disabled={busy} onClick={cancelAmendment}>Hủy chỉnh sửa</button>
      </div>}
      {recovery && <div className="review-error" role="alert">
        <p>Thiết bị này còn một bản nháp. Bạn muốn tiếp tục với bản nào?</p>
        <div className="review-actions">
          <button type="button" className="secondary" onClick={() => { writeLocalDraft(key, null); setRecovery(null); }}>Bản đã lưu</button>
          <button type="button" onClick={() => { queue(recovery); setRecovery(null); }}>Bản trên thiết bị</button>
        </div>
      </div>}
      {saveError}
      {status && <p className="hint" role="status">{status}</p>}
      {reviewing && <div className="review-confirm panel">
        <h2 ref={reviewHeading} tabIndex={-1}>Xem lại chỉnh sửa</h2>
        <p>{count ? `Studio sẽ nhận góp ý cho ${count} ảnh ở vòng này.`
          : "Studio sẽ nhận xác nhận bạn đã duyệt bộ ảnh và bỏ các góp ý đã gửi trước đó."}</p>
      </div>}
      {(!reviewing || count > 0) && <PhotoReviewGallery albumId={album.id} round={number}
        folder={reviewing ? null : folder} feedbackOnly={reviewing} feedback={feedback}
        feedbackPhotoIds={reviewing && amending ? Object.keys(feedback).filter((id) => hasReviewFeedback(feedback[id])) : undefined}
        onEdit={editable ? edit : undefined} notice={saveError} downloadEnabled={downloadEnabled} />}
    </section>
    {!locked && <div className="review-submit-bar">
      <div className="review-submit-inner">
        {reviewing
          ? <button type="button" className="secondary" disabled={busy}
              onClick={() => { setReviewing(false); setError(""); }}>Về album</button>
          : <span className="counter" id="review-submit-summary">{count ? `${count} ảnh cần sửa`
            : amending ? "0 ảnh cần sửa" : "Thêm ghi chú để gửi"}</span>}
        {reviewing
          ? <button type="button" disabled={busy || conflict} onClick={() => void submit()}>
              <Send size={16} aria-hidden="true" /> {busy ? "Đang gửi…" : amending ? "Xác nhận gửi bản cập nhật" : "Xác nhận gửi"}
            </button>
          : <button type="button" disabled={!editable || conflict || !canSubmit} aria-describedby="review-submit-summary"
              onClick={() => void prepare()}><Send size={16} aria-hidden="true" /> {amending ? "Gửi bản cập nhật" : "Gửi chỉnh sửa"}</button>}
      </div>
    </div>}
  </main>;
}
