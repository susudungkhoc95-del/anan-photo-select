import { createHash, randomUUID } from "crypto";
import { albumSpreadsheetUrl, archiveAlbum, getGoogleApi, getWorkflowWorkspaceId, listAlbums, quoteSheet } from "@/lib/google";
import type { Album, Selection, WorkflowActivity, WorkflowBoard, WorkflowCard, WorkflowCardLabel, WorkflowLabel, WorkflowLink, WorkflowList } from "@/lib/types";
import { dpDriveDownloadUrl } from "@/lib/drive-handoff";
import { insertAppRecordOnce, readAppRecords, removeAppRecord, saveAppRecord } from "@/lib/supabase";
import { compareWorkflowDoneCards, workflowCardMatches } from "@/lib/workflow-utils";
import { sendWorkflowMoveTelegram, sendWorkflowReturnDateTelegram } from "@/lib/telegram";

const TABS = {
  lists: "WorkflowLists",
  cards: "WorkflowCards",
  links: "WorkflowLinks",
  activities: "WorkflowActivities",
  labels: "WorkflowLabels",
  cardLabels: "WorkflowCardLabels"
} as const;

const LABEL_COLORS = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#3b82f6", "#a855f7"] as const;
type WorkflowScope = "dp" | "show";

function workflowScope(payload?: Record<string, unknown>): WorkflowScope {
  return payload?.scope === "show" ? "show" : "dp";
}

type TabName = (typeof TABS)[keyof typeof TABS];
const workspaceQueues = new Map<string, Promise<void>>();

function text(value: unknown, max = 1000) {
  return String(value || "").trim().slice(0, max);
}

function requiredText(value: unknown, label: string, max = 200) {
  const result = text(value, max);
  if (!result) throw new Error(`${label} không được để trống.`);
  return result;
}

function position(value: unknown) {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

const ORDER_GAP = 1000000;
const ORDER_WIDTH = 14;

function legacyOrderKey(value: number) {
  return String(Math.max(0, Math.round(value)) * ORDER_GAP).padStart(ORDER_WIDTH, "0");
}

function orderKey(value: unknown, fallbackPosition: number) {
  const key = text(value, 40);
  return key || legacyOrderKey(fallbackPosition);
}

function orderKeyBetween(previous?: string, next?: string) {
  const left = previous ? BigInt(previous) : BigInt(0);
  const right = next ? BigInt(next) : left + BigInt(ORDER_GAP * 2);
  if (right - left <= BigInt(1)) return null;
  return String((left + right) / BigInt(2)).padStart(ORDER_WIDTH, "0");
}

function now() { return new Date().toISOString(); }

function isUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch { return false; }
}

async function serialise<T>(workspaceId: string, work: () => Promise<T>) {
  const previous = workspaceQueues.get(workspaceId) || Promise.resolve();
  let release!: () => void;
  const queued = new Promise<void>((resolve) => { release = resolve; });
  workspaceQueues.set(workspaceId, queued);
  await previous.catch(() => {});
  try { return await work(); }
  finally {
    release();
    if (workspaceQueues.get(workspaceId) === queued) workspaceQueues.delete(workspaceId);
  }
}

async function rows(tab: TabName, workspaceId?: string, options: Parameters<typeof readAppRecords>[2] = {}) {
  const records = await readAppRecords(tab, workspaceId, options);
  return records.map((record) => ({
    id: record.record_id,
    workspaceId: record.workspace_id,
    values: Array.isArray(record.payload) ? record.payload.map((cell) => String(cell ?? "")) : [],
    // Keep the database timestamp available for paged collections. The DONE
    // page is fetched by this field, so using it for the final sort prevents
    // the fetch order and display order from disagreeing when payload dates
    // are stale or were written by an older version.
    updatedAt: record.updated_at || ""
  })).filter((item) => item.values[0]);
}

async function writeRow(tab: TabName, id: string, workspaceId: string, values: string[]) {
  await saveAppRecord(tab, id, values, workspaceId);
}

async function clearRecord(tab: TabName, id: string, workspaceId: string) {
  await removeAppRecord(tab, id, workspaceId);
}

function listFrom(values: string[]): WorkflowList {
  return { id: values[0], workspaceId: values[1], name: values[2], position: position(values[3]), systemKey: values[4] as WorkflowList["systemKey"], createdAt: values[5], updatedAt: values[6] };
}
function cardFrom(values: string[]): WorkflowCard {
  return { id: values[0], workspaceId: values[1], listId: values[2], title: values[3], note: values[4], weddingDate: values[15] || "", position: position(values[5]), orderKey: orderKey(values[19], position(values[5])), source: values[6] === "dp_select" ? "dp_select" : "manual", dpSelectAlbumId: values[7], dpSelectSubmissionId: values[8], selectionSubmittedAt: values[9], createdAt: values[10], updatedAt: values[11], completedAt: values[12], createdBy: values[13], dpSummary: values[14] || "", dpAlbumNote: values[16] || "", dpPhotoNoteCount: position(values[17]), photoReturnDate: values[18] || "" };
}
function linkFrom(values: string[]): WorkflowLink {
  return { id: values[0], workspaceId: values[1], cardId: values[2], label: values[3], url: values[4], position: position(values[5]), createdAt: values[6], updatedAt: values[7] };
}
function activityFrom(values: string[]): WorkflowActivity {
  return { id: values[0], workspaceId: values[1], cardId: values[2], activityType: values[3], description: values[4], oldValue: values[5], newValue: values[6], actorId: values[7], actorName: values[8], source: values[9] === "dp_select" ? "dp_select" : "manual", createdAt: values[10] };
}
function labelFrom(values: string[]): WorkflowLabel {
  return { id: values[0], workspaceId: values[1], name: values[2], color: values[3] || "#3b82f6", position: position(values[4]), createdAt: values[5], updatedAt: values[6] };
}
function cardLabelFrom(values: string[]): WorkflowCardLabel {
  return { id: values[0], workspaceId: values[1], cardId: values[2], labelId: values[3], createdAt: values[4] };
}

function listValues(record: WorkflowList) { return [record.id, record.workspaceId, record.name, String(record.position), record.systemKey, record.createdAt, record.updatedAt]; }
function cardValues(record: WorkflowCard) { return [record.id, record.workspaceId, record.listId, record.title, record.note, String(record.position), record.source, record.dpSelectAlbumId, record.dpSelectSubmissionId, record.selectionSubmittedAt, record.createdAt, record.updatedAt, record.completedAt, record.createdBy, record.dpSummary, record.weddingDate, record.dpAlbumNote, String(record.dpPhotoNoteCount), record.photoReturnDate, record.orderKey]; }
function linkValues(record: WorkflowLink) { return [record.id, record.workspaceId, record.cardId, record.label, record.url, String(record.position), record.createdAt, record.updatedAt]; }
function activityValues(record: WorkflowActivity) { return [record.id, record.workspaceId, record.cardId, record.activityType, record.description, record.oldValue, record.newValue, record.actorId, record.actorName, record.source, record.createdAt]; }
function labelValues(record: WorkflowLabel) { return [record.id, record.workspaceId, record.name, record.color, String(record.position), record.createdAt, record.updatedAt]; }
function cardLabelValues(record: WorkflowCardLabel) { return [record.id, record.workspaceId, record.cardId, record.labelId, record.createdAt]; }

async function readBoard(workspaceId: string, doneOffset = 0, includeAllDone = true): Promise<WorkflowBoard> {
  const listRows = await rows(TABS.lists, workspaceId);
  const lists = listRows.map((row) => row.values).map(listFrom).sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  const doneList = lists.find((list) => list.systemKey === "DONE");
  const pageSize = 20;
  // Merge bounded streams so legacy cards use createdAt when completedAt is absent.
  const doneRows = !includeAllDone && doneList ? await Promise.all([
    rows(TABS.cards, workspaceId, { payloadIndex: 2, payloadEquals: doneList.id, nonEmptyPayloadIndex: 12, orderByPayload: 12, secondaryOrderByPayload: 10, ascending: false, limit: doneOffset + pageSize + 1 }),
    rows(TABS.cards, workspaceId, { payloadIndex: 2, payloadEquals: doneList.id, emptyPayloadIndex: 12, orderByPayload: 10, ascending: false, limit: doneOffset + pageSize + 1 })
  ]).then((streams) => streams.flat().sort((a, b) => (b.values[12] || b.values[10]).localeCompare(a.values[12] || a.values[10]) || b.values[10].localeCompare(a.values[10]) || a.id.localeCompare(b.id))) : [];
  const doneHasMore = doneRows.length > doneOffset + pageSize;
  const [cardRows, linkRows, activityRows, labelRows, cardLabelRows] = await Promise.all([
    doneList && !includeAllDone ? Promise.all([
      rows(TABS.cards, workspaceId, { payloadIndex: 2, payloadNotEquals: doneList.id }),
      Promise.resolve(doneRows.slice(doneOffset, doneOffset + pageSize))
    ]).then(([active, done]) => [...active, ...done]) : rows(TABS.cards, workspaceId),
    rows(TABS.links, workspaceId),
    rows(TABS.activities, workspaceId),
    rows(TABS.labels, workspaceId),
    rows(TABS.cardLabels, workspaceId)
  ]);
  const cards = cardRows.map((row) => row.values).map(cardFrom).sort((a, b) => {
    if (doneList && a.listId === doneList.id && b.listId === doneList.id) {
      // Newest completed card first. Legacy DONE cards without completedAt
      // fall back to createdAt, never updatedAt (which is edit-sensitive).
      return compareWorkflowDoneCards(a, b);
    }
    return a.listId.localeCompare(b.listId) || a.orderKey.localeCompare(b.orderKey) || a.createdAt.localeCompare(b.createdAt);
  });
  const doneLoaded = cards.filter((card) => card.listId === doneList?.id).length;
  return {
    workspaceId,
    lists,
    cards,
    doneHasMore,
    doneNextOffset: doneList ? doneOffset + doneLoaded : 0,
    links: linkRows.map((row) => row.values).map(linkFrom).sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt)),
    activities: activityRows.map((row) => row.values).map(activityFrom).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    labels: labelRows.map((row) => row.values).map(labelFrom).sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt)),
    cardLabels: cardLabelRows.map((row) => row.values).map(cardLabelFrom)
  };
}

async function appendActivity(workspaceId: string, cardId: string, activityType: string, description: string, source: WorkflowActivity["source"], oldValue = "", newValue = "") {
  const record: WorkflowActivity = { id: randomUUID(), workspaceId, cardId, activityType, description, oldValue, newValue, actorId: source === "dp_select" ? "dp_select" : "admin", actorName: source === "dp_select" ? "DP Select" : "Quản trị", source, createdAt: now() };
  await writeRow(TABS.activities, record.id, workspaceId, activityValues(record));
  return record;
}

async function ensureDefaultLists(workspaceId: string, scope: WorkflowScope = "dp") {
  const lists = (await rows(TABS.lists, workspaceId)).map((row) => listFrom(row.values));
  const defaults: Array<{ name: string; systemKey: WorkflowList["systemKey"] }> = [
    { name: "CẦN LÀM", systemKey: "TODO_INBOX" },
    { name: "ĐANG LÀM", systemKey: "IN_PROGRESS" },
    { name: "DONE", systemKey: "DONE" }
  ];
  if (scope === "dp") defaults.push({ name: "CHƯA CHỌN XONG", systemKey: "WAITING_SELECTION" });
  let nextPosition = Math.max(-1, ...lists.map((list) => list.position)) + 1;
  for (const item of defaults) {
    if (lists.some((list) => list.systemKey === item.systemKey)) continue;
    const timestamp = now();
    const list: WorkflowList = { id: randomUUID(), workspaceId, name: item.name, position: nextPosition++, systemKey: item.systemKey, createdAt: timestamp, updatedAt: timestamp };
    await writeRow(TABS.lists, list.id, workspaceId, listValues(list));
  }
}

async function activeAlbums() {
  const items: Array<Album & { clientUrl: string }> = [];
  let offset = 0;
  do {
    const page = await listAlbums({ status: "active", sortOrder: "oldest", offset, limit: 80 }) as { items: Array<Album & { clientUrl: string }>; hasMore: boolean; nextOffset: number };
    items.push(...page.items);
    offset = page.nextOffset;
    if (!page.hasMore) return items;
  } while (offset < 10_000);
  return items;
}

async function syncCustomerChatLink(workspaceId: string, links: WorkflowLink[], cardId: string, customerChatUrl?: string) {
  if (!customerChatUrl) return;
  const current = links.find((link) => link.cardId === cardId && link.label === "Nhóm chat khách");
  if (current) {
    if (current.url === customerChatUrl) return;
    current.url = customerChatUrl;
    current.updatedAt = now();
    await writeRow(TABS.links, current.id, workspaceId, linkValues(current));
    return;
  }
  const timestamp = now();
  const record: WorkflowLink = { id: randomUUID(), workspaceId, cardId, label: "Nhóm chat khách", url: customerChatUrl, position: Math.max(-1, ...links.filter((link) => link.cardId === cardId).map((link) => link.position)) + 1, createdAt: timestamp, updatedAt: timestamp };
  await writeRow(TABS.links, record.id, workspaceId, linkValues(record));
  links.push(record);
}

/** Keeps a final system column in sync with active albums that customers have not submitted yet. */
async function syncWaitingSelectionCards(workspaceId: string, board: WorkflowBoard, reload = () => readBoard(workspaceId), albumsPromise = activeAlbums()): Promise<WorkflowBoard> {
  const waiting = board.lists.find((list) => list.systemKey === "WAITING_SELECTION");
  if (!waiting) return board;
  const albums = await albumsPromise;
  const activeAlbumIds = new Set(albums.map((album) => album.id));
  const orphanCards = board.cards.filter((card) =>
    card.source === "dp_select" &&
    card.listId === waiting.id &&
    card.dpSelectAlbumId &&
    !activeAlbumIds.has(card.dpSelectAlbumId)
  );
  if (orphanCards.length) {
    // Deleting/archiving an album removes it from the active album feed, but
    // its automatically-created Workflow card is stored separately. Remove
    // that waiting card and its related records during the next sync.
    await Promise.all(orphanCards.flatMap((card) => [
      clearRecord(TABS.cards, card.id, workspaceId),
      ...board.links.filter((link) => link.cardId === card.id).map((link) => clearRecord(TABS.links, link.id, workspaceId)),
      ...board.cardLabels.filter((assignment) => assignment.cardId === card.id).map((assignment) => clearRecord(TABS.cardLabels, assignment.id, workspaceId)),
      ...board.activities.filter((activity) => activity.cardId === card.id).map((activity) => clearRecord(TABS.activities, activity.id, workspaceId))
    ]));
    board.cards = board.cards.filter((card) => !orphanCards.some((orphan) => orphan.id === card.id));
    board.links = board.links.filter((link) => !orphanCards.some((orphan) => orphan.id === link.cardId));
    board.cardLabels = board.cardLabels.filter((assignment) => !orphanCards.some((orphan) => orphan.id === assignment.cardId));
    board.activities = board.activities.filter((activity) => !orphanCards.some((orphan) => orphan.id === activity.cardId));
  }
  const existingByAlbumId = new Map(board.cards.filter((card) => card.dpSelectAlbumId).map((card) => [card.dpSelectAlbumId, card]));
  let nextPosition = Math.max(-1, ...board.cards.filter((card) => card.listId === waiting.id).map((card) => card.position)) + 1;
  let changed = false;
  for (const album of albums) {
    const existing = existingByAlbumId.get(album.id);
    if (existing) {
      await syncCustomerChatLink(workspaceId, board.links, existing.id, album.customerChatUrl);
      continue;
    }
    if (album.submittedAt) continue;
    const timestamp = now();
    // The card represents the album from its creation, even though Workflow may
    // first discover it a few moments later during a background sync.
    const cardCreatedAt = album.createdAt || timestamp;
    const cardId = `dp_${createHash("sha256").update(`${workspaceId}:${album.id}`).digest("hex").slice(0, 24)}`;
    const card: WorkflowCard = {
      id: cardId, workspaceId, listId: waiting.id, title: text(album.title, 200) || "Album DP Select", note: "", weddingDate: album.weddingDate || "", photoReturnDate: "", position: nextPosition, orderKey: legacyOrderKey(nextPosition++),
      source: "dp_select", dpSelectAlbumId: album.id, dpSelectSubmissionId: "", selectionSubmittedAt: "", createdAt: cardCreatedAt, updatedAt: timestamp,
      completedAt: "", createdBy: "dp_select", dpSummary: `Chờ khách gửi ảnh chọn · ${album.photoCount} ảnh trong album`, dpAlbumNote: "", dpPhotoNoteCount: 0
    };
    await writeRow(TABS.cards, card.id, workspaceId, cardValues(card));
    const link: WorkflowLink = { id: randomUUID(), workspaceId, cardId: card.id, label: "Link chọn ảnh", url: album.clientUrl, position: 0, createdAt: timestamp, updatedAt: timestamp };
    await writeRow(TABS.links, link.id, workspaceId, linkValues(link));
    if (album.customerChatUrl) {
      const chatLink: WorkflowLink = { id: randomUUID(), workspaceId, cardId: card.id, label: "Nhóm chat khách", url: album.customerChatUrl, position: 1, createdAt: timestamp, updatedAt: timestamp };
      await writeRow(TABS.links, chatLink.id, workspaceId, linkValues(chatLink));
    }
    await appendActivity(workspaceId, card.id, "CARD_WAITING_FOR_SELECTION", "Đã tạo thẻ chờ khách gửi ảnh chọn.", "dp_select");
    changed = true;
  }
  return changed ? reload() : board;
}

/** Repair legacy/stale Sheet links from the album's canonical spreadsheet ID. */
async function syncResultSheetLinks(workspaceId: string, board: WorkflowBoard, albums: Array<Album & { clientUrl: string }>) {
  const albumsById = new Map(albums.map((album) => [album.id, album]));
  let changed = false;
  for (const card of board.cards.filter((item) => item.source === "dp_select" && item.dpSelectAlbumId)) {
    const album = albumsById.get(card.dpSelectAlbumId);
    if (!album?.spreadsheetId) continue;
    const expectedUrl = albumSpreadsheetUrl(album);
    const sheetLink = board.links.find((link) => link.cardId === card.id && link.label === "Sheet ảnh chọn");
    if (sheetLink) {
      if (sheetLink.url === expectedUrl) continue;
      sheetLink.url = expectedUrl;
      sheetLink.updatedAt = now();
      await writeRow(TABS.links, sheetLink.id, workspaceId, linkValues(sheetLink));
    } else {
      const timestamp = now();
      const link: WorkflowLink = {
        id: randomUUID(), workspaceId, cardId: card.id, label: "Sheet ảnh chọn", url: expectedUrl,
        position: Math.max(-1, ...board.links.filter((item) => item.cardId === card.id).map((item) => item.position)) + 1,
        createdAt: timestamp, updatedAt: timestamp
      };
      await writeRow(TABS.links, link.id, workspaceId, linkValues(link));
    }
    changed = true;
  }
  return changed;
}

async function boardForCurrentWorkspace(scope: WorkflowScope = "dp", doneOffset = 0, paged = false) {
  const workspaceId = getWorkflowWorkspaceId(scope);
  await ensureDefaultLists(workspaceId, scope);
  const reload = () => readBoard(workspaceId, doneOffset, !paged);
  let board = await reload();
  if (scope === "show") return board;
  const albumsPromise = activeAlbums();
  board = await syncWaitingSelectionCards(workspaceId, board, reload, albumsPromise);
  return await syncResultSheetLinks(workspaceId, board, await albumsPromise) ? reload() : board;
}

function findList(board: WorkflowBoard, id: unknown) {
  const list = board.lists.find((item) => item.id === text(id, 100));
  if (!list) throw new Error("Không tìm thấy danh sách.");
  return list;
}

function findCard(board: WorkflowBoard, id: unknown) {
  const card = board.cards.find((item) => item.id === text(id, 100));
  if (!card) throw new Error("Không tìm thấy thẻ.");
  return card;
}

function findLabel(board: WorkflowBoard, id: unknown) {
  const label = board.labels.find((item) => item.id === text(id, 100));
  if (!label) throw new Error("Không tìm thấy nhãn.");
  return label;
}

async function syncNoteLabel(workspaceId: string, board: WorkflowBoard, card: WorkflowCard) {
  const labelName = "note";
  let noteLabel = board.labels.find((label) => ["note", "có ghi chú"].includes(label.name.trim().toLocaleLowerCase()));
  if (noteLabel && noteLabel.name !== labelName) {
    noteLabel.name = labelName;
    noteLabel.updatedAt = now();
    await writeRow(TABS.labels, noteLabel.id, workspaceId, labelValues(noteLabel));
  }
  if (card.note.trim() && !noteLabel) {
    const timestamp = now();
    noteLabel = { id: randomUUID(), workspaceId, name: labelName, color: "#3b82f6", position: Math.max(-1, ...board.labels.map((label) => label.position)) + 1, createdAt: timestamp, updatedAt: timestamp };
    await writeRow(TABS.labels, noteLabel.id, workspaceId, labelValues(noteLabel));
    board.labels.push(noteLabel);
  }
  if (!noteLabel) return;
  const assignments = board.cardLabels.filter((assignment) => assignment.cardId === card.id && assignment.labelId === noteLabel!.id);
  if (card.note.trim() && !assignments.length) {
    const assignment: WorkflowCardLabel = { id: randomUUID(), workspaceId, cardId: card.id, labelId: noteLabel.id, createdAt: now() };
    await writeRow(TABS.cardLabels, assignment.id, workspaceId, cardLabelValues(assignment));
    board.cardLabels.push(assignment);
  } else if (!card.note.trim()) {
    await Promise.all(assignments.map((assignment) => clearRecord(TABS.cardLabels, assignment.id, workspaceId)));
  }
}

function labelColor(value: unknown) {
  const color = text(value, 7);
  if (!(LABEL_COLORS as readonly string[]).includes(color.toLowerCase())) throw new Error("Hãy chọn một trong 6 màu nhãn có sẵn.");
  return color.toLowerCase();
}

function normalizeWeddingDate(value: unknown) {
  const date = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "";
}

async function assignCardOrderKey(workspaceId: string, cards: WorkflowCard[], card: WorkflowCard, beforeCardId: string | undefined, dropPosition: "top" | "before" | "bottom") {
  const ordered = cards.filter((item) => item.id !== card.id).sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.createdAt.localeCompare(b.createdAt));
  let index = dropPosition === "bottom" ? ordered.length : 0;
  if (dropPosition === "before" && beforeCardId) {
    const beforeIndex = ordered.findIndex((item) => item.id === beforeCardId);
    if (beforeIndex >= 0) index = beforeIndex;
  }
  let key = orderKeyBetween(ordered[index - 1]?.orderKey, ordered[index]?.orderKey);
  if (!key) {
    // Re-index only when the available key space is exhausted, not on every
    // drag. This is rare and keeps normal moves to a single card write.
    for (const [position, item] of ordered.entries()) {
      item.position = position;
      item.orderKey = legacyOrderKey(position + 1);
      item.updatedAt = now();
      await writeRow(TABS.cards, item.id, workspaceId, cardValues(item));
    }
    key = orderKeyBetween(ordered[index - 1]?.orderKey, ordered[index]?.orderKey)!;
  }
  card.orderKey = key;
  card.position = index;
}

export async function getWorkflowBoard(payload: Record<string, unknown> = {}) {
  const scope = workflowScope(payload);
  const workspaceId = getWorkflowWorkspaceId(scope);
  const doneOffset = Math.max(0, Number(payload.doneOffset) || 0);
  const query = text(payload.query, 500).trim();
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(scope, doneOffset, !query);
    if (!query) return board;
    const cards = board.cards.filter((card) => workflowCardMatches(card, board.links.filter((link) => link.cardId === card.id), query, board.labels.filter((label) => board.cardLabels.some((assignment) => assignment.cardId === card.id && assignment.labelId === label.id)).map((label) => label.name), board.lists.find((list) => list.id === card.listId)));
    const ids = new Set(cards.map((card) => card.id));
    return { ...board, cards, links: board.links.filter((link) => ids.has(link.cardId)), activities: board.activities.filter((activity) => ids.has(activity.cardId)), cardLabels: board.cardLabels.filter((label) => ids.has(label.cardId)), doneHasMore: false };
  });
}

export async function getWorkflowDoneCards(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  const listId = requiredText(payload.listId, "Danh sách", 100);
  // The board already includes links, labels and activity for every card.
  const cardRows = await rows(TABS.cards, workspaceId, { payloadIndex: 2, payloadEquals: listId });
  return cardRows.map((row) => cardFrom(row.values)).sort(compareWorkflowDoneCards);
}

export async function getClassifierSheet(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  const cardId = text(payload.cardId, 100);
  if (!cardId) throw new Error("Không tìm thấy thẻ DP Select.");
  const [cardRows, linkRows] = await Promise.all([
    rows(TABS.cards, workspaceId, { payloadIndex: 0, payloadEquals: cardId }),
    rows(TABS.links, workspaceId, { payloadIndex: 2, payloadEquals: cardId })
  ]);
  const card = cardRows.map((row) => cardFrom(row.values)).find((item) => item.id === cardId);
  if (!card || card.source !== "dp_select") throw new Error("Không tìm thấy thẻ DP Select.");
  const link = linkRows.map((row) => linkFrom(row.values)).find((item) => item.cardId === card.id && item.label === "Sheet ảnh chọn");
  if (!link) throw new Error("Thẻ chưa có Sheet ảnh chọn.");
  const url = new URL(link.url);
  if (url.hostname !== "docs.google.com") throw new Error("Link Sheet không hợp lệ.");
  const spreadsheetId = url.pathname.match(/^\/spreadsheets\/d\/([\w-]+)/)?.[1];
  const gid = url.searchParams.get("gid") || new URLSearchParams(url.hash.slice(1)).get("gid");
  if (!spreadsheetId || !gid || !/^\d+$/.test(gid)) throw new Error("Link Sheet phải có ID và gid của trang ảnh chọn.");
  const { sheets } = getGoogleApi();
  const metadata = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(sheetId,title)" });
  const title = metadata.data.sheets?.find((s) => s.properties?.sheetId === Number(gid))?.properties?.title;
  if (!title) throw new Error("Không tìm thấy trang Sheet ảnh chọn.");
  const result = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${quoteSheet(title)}!A:D` });
  const sheetRows = result.data.values || [];
  const header = (sheetRows[0] || []).map((v: unknown) => String(v).trim().toUpperCase());
  if (header[1] !== "TÊN FILE" || header[2] !== "AP" || header[3] !== "ĐB") throw new Error("Cấu trúc Sheet không đúng: cần cột TÊN FILE, AP và ĐB.");
  const truthy = (v: unknown) => ["x", "yes", "true", "ok", "y", "có", "co", "1"].includes(String(v || "").trim().toLowerCase());
  return sheetRows.slice(1).filter((r) => String(r[1] || "").trim()).map((r) => ({ name: String(r[1]).trim(), group: truthy(r[2]) ? "ANH PHONG" : truthy(r[3]) ? "ANH DE BAN" : "ANH SUA" }));
}

export async function createWorkflowList(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const timestamp = now();
    const record: WorkflowList = { id: randomUUID(), workspaceId, name: requiredText(payload.name, "Tên danh sách"), position: Math.max(-1, ...board.lists.map((list) => list.position)) + 1, systemKey: "", createdAt: timestamp, updatedAt: timestamp };
    await writeRow(TABS.lists, record.id, workspaceId, listValues(record));
    return record;
  });
}

export async function updateWorkflowList(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const record = findList(board, payload.listId);
    const name = requiredText(payload.name, "Tên danh sách");
    if (name !== record.name) { record.name = name; record.updatedAt = now(); await writeRow(TABS.lists, record.id, workspaceId, listValues(record)); }
    return record;
  });
}

export async function reorderWorkflowLists(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    let orderedIds = Array.isArray(payload.orderedIds) ? payload.orderedIds.map((id) => text(id, 100)) : [];
    const valid = new Set(board.lists.map((list) => list.id));
    if (orderedIds.length !== board.lists.length || orderedIds.some((id) => !valid.has(id)) || new Set(orderedIds).size !== orderedIds.length) throw new Error("Thứ tự danh sách không hợp lệ.");
    const waitingId = board.lists.find((list) => list.systemKey === "WAITING_SELECTION")?.id;
    if (waitingId) orderedIds = [...orderedIds.filter((id) => id !== waitingId), waitingId];
    await Promise.all(orderedIds.map(async (id, index) => {
      const record = board.lists.find((list) => list.id === id)!;
      if (record.position === index) return;
      record.position = index; record.updatedAt = now();
      await writeRow(TABS.lists, record.id, workspaceId, listValues(record));
    }));
    return { ok: true };
  });
}

export async function deleteWorkflowList(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const record = findList(board, payload.listId);
    if (record.systemKey === "WAITING_SELECTION") throw new Error("Danh sách chờ khách chọn ảnh là danh sách hệ thống, không thể xoá.");
    const cards = board.cards.filter((card) => card.listId === record.id);
    const requiresTarget = cards.length > 0 || record.systemKey === "TODO_INBOX";
    const target = requiresTarget ? findList(board, payload.targetListId) : undefined;
    if (target?.id === record.id) throw new Error("Hãy chọn danh sách khác để chuyển thẻ.");
    if (record.systemKey === "TODO_INBOX" && !target) throw new Error("Danh sách nhận thẻ tự động phải được chuyển sang một danh sách khác.");
    if (target && record.systemKey === "TODO_INBOX") { target.systemKey = "TODO_INBOX"; target.updatedAt = now(); await writeRow(TABS.lists, target.id, workspaceId, listValues(target)); }
    for (const card of cards) {
      card.listId = target!.id; card.updatedAt = now();
      await writeRow(TABS.cards, card.id, workspaceId, cardValues(card));
      await appendActivity(workspaceId, card.id, "CARD_MOVED", `Đã chuyển thẻ từ “${record.name}” sang “${target!.name}”.`, "manual", record.id, target!.id);
    }
    await clearRecord(TABS.lists, record.id, workspaceId);
    return { ok: true };
  });
}

export async function createWorkflowCard(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const list = findList(board, payload.listId || board.lists[0]?.id);
    const timestamp = now();
    const requestedId = text(payload.cardId, 100);
    const cardId = /^[A-Za-z0-9_-]{1,100}$/.test(requestedId) ? requestedId : randomUUID();
    const nextPosition = Math.max(-1, ...board.cards.filter((item) => item.listId === list.id).map((item) => item.position)) + 1;
    const lastCard = board.cards.filter((item) => item.listId === list.id).sort((a, b) => a.orderKey.localeCompare(b.orderKey)).at(-1);
    const labelIds = Array.isArray(payload.labelIds) ? payload.labelIds.map((id) => text(id, 100)).filter(Boolean) : [];
    if (new Set(labelIds).size !== labelIds.length) throw new Error("Nhãn bị trùng.");
    labelIds.forEach((id) => findLabel(board, id));
    const card: WorkflowCard = { id: cardId, workspaceId, listId: list.id, title: requiredText(payload.title, "Tên thẻ"), note: text(payload.note, 5000), weddingDate: normalizeWeddingDate(payload.weddingDate), photoReturnDate: normalizeWeddingDate(payload.photoReturnDate), position: nextPosition, orderKey: orderKeyBetween(lastCard?.orderKey) || legacyOrderKey(nextPosition), source: "manual", dpSelectAlbumId: "", dpSelectSubmissionId: "", selectionSubmittedAt: "", createdAt: timestamp, updatedAt: timestamp, completedAt: list.systemKey === "DONE" ? timestamp : "", createdBy: "admin", dpSummary: "", dpAlbumNote: "", dpPhotoNoteCount: 0 };
    await writeRow(TABS.cards, card.id, workspaceId, cardValues(card));
    await syncNoteLabel(workspaceId, board, card);
    for (const labelId of labelIds) {
      const assignment: WorkflowCardLabel = { id: randomUUID(), workspaceId, cardId: card.id, labelId, createdAt: timestamp };
      await writeRow(TABS.cardLabels, assignment.id, workspaceId, cardLabelValues(assignment));
    }
    await appendActivity(workspaceId, card.id, "CARD_CREATED", "Đã tạo thẻ thủ công.", "manual");
    return card;
  });
}

export async function updateWorkflowCard(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const card = findCard(board, payload.cardId);
    const title = requiredText(payload.title, "Tên thẻ");
    const note = text(payload.note, 5000);
    const weddingDate = payload.weddingDate === undefined ? card.weddingDate : normalizeWeddingDate(payload.weddingDate);
    const photoReturnDate = payload.photoReturnDate === undefined ? card.photoReturnDate : normalizeWeddingDate(payload.photoReturnDate);
    if (card.title !== title) await appendActivity(workspaceId, card.id, "CARD_TITLE_UPDATED", "Đã cập nhật tên thẻ.", "manual", card.title, title);
    if (card.note !== note) await appendActivity(workspaceId, card.id, "CARD_NOTE_UPDATED", "Đã cập nhật ghi chú.", "manual", card.note, note);
    card.title = title; card.note = note; card.weddingDate = weddingDate; card.photoReturnDate = photoReturnDate; card.updatedAt = now();
    await writeRow(TABS.cards, card.id, workspaceId, cardValues(card));
    await syncNoteLabel(workspaceId, board, card);
    return card;
  });
}

async function readWorkflowCard(workspaceId: string, cardId: string) {
  const [row] = await rows(TABS.cards, workspaceId, { payloadIndex: 0, payloadEquals: cardId, limit: 1 });
  return row ? cardFrom(row.values) : null;
}

// A move check must never synchronize albums, create lists or depend on DONE pagination.
export async function getWorkflowCard(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  const cardId = requiredText(payload.cardId, "Thẻ", 100);
  return serialise(workspaceId, () => readWorkflowCard(workspaceId, cardId));
}

export async function moveWorkflowCard(payload: Record<string, unknown>, afterResponse: (task: () => Promise<void>) => void) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    await ensureDefaultLists(workspaceId, workflowScope(payload));
    const [listRows, card] = await Promise.all([
      rows(TABS.lists, workspaceId),
      readWorkflowCard(workspaceId, requiredText(payload.cardId, "Thẻ", 100))
    ]);
    if (!card) throw new Error("Không tìm thấy thẻ.");
    const lists = listRows.map((row) => listFrom(row.values));
    const sourceList = lists.find((list) => list.id === card.listId);
    const targetList = lists.find((list) => list.id === text(payload.targetListId, 100));
    if (!sourceList || !targetList) throw new Error("Không tìm thấy danh sách.");
    // Ignore a repeated drop or stale drag after another move.
    if (payload.sourceListId && payload.sourceListId !== card.listId) return card;
    if (targetList.systemKey === "DONE" && sourceList.id === targetList.id) return card;
    card.listId = targetList.id;
    card.updatedAt = now();
    if (targetList.systemKey === "DONE") {
      // DONE is ordered by completion time. Never read or reindex its entire archive.
      card.completedAt = card.updatedAt;
      card.position = 0;
      card.orderKey = String(Date.parse(card.completedAt)).padStart(ORDER_WIDTH, "0");
    } else {
      const targetRows = await rows(TABS.cards, workspaceId, { payloadIndex: 2, payloadEquals: targetList.id });
      const beforeCardId = text(payload.beforeCardId, 100) || undefined;
      const dropPosition = payload.dropPosition === "bottom" ? "bottom" : beforeCardId ? "before" : "top";
      await assignCardOrderKey(workspaceId, targetRows.map((row) => cardFrom(row.values)), card, beforeCardId, dropPosition);
    }
    await writeRow(TABS.cards, card.id, workspaceId, cardValues(card));
    if (targetList.systemKey === "DONE" && card.dpSelectAlbumId) {
      await archiveAlbum(card.dpSelectAlbumId);
    } else if (sourceList.systemKey === "DONE" && card.dpSelectAlbumId) {
      await archiveAlbum(card.dpSelectAlbumId, true);
    }
    if (sourceList.id !== targetList.id) {
      await appendActivity(workspaceId, card.id, "CARD_MOVED", `Đã chuyển thẻ từ “${sourceList.name}” sang “${targetList.name}”.`, "manual", sourceList.id, targetList.id);
      if (workflowScope(payload) === "dp") {
        afterResponse(async () => {
          try {
            await sendWorkflowMoveTelegram({ title: card.title, fromList: sourceList.name, toList: targetList.name, movedAt: card.updatedAt, scope: "dp" });
          } catch (error) {
            console.error("Telegram move notification failed", error);
          }
        });
      }
    }
    return card;
  });
}

export async function deleteWorkflowCard(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const card = findCard(board, payload.cardId);
    await clearRecord(TABS.cards, card.id, workspaceId);
    await Promise.all(board.links.filter((link) => link.cardId === card.id).map((link) => clearRecord(TABS.links, link.id, workspaceId)));
    await Promise.all(board.cardLabels.filter((assignment) => assignment.cardId === card.id).map((assignment) => clearRecord(TABS.cardLabels, assignment.id, workspaceId)));
    await Promise.all(board.activities.filter((activity) => activity.cardId === card.id).map((activity) => clearRecord(TABS.activities, activity.id, workspaceId)));
    return { ok: true };
  });
}

export async function createWorkflowLabel(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const timestamp = now();
    const record: WorkflowLabel = { id: randomUUID(), workspaceId, name: requiredText(payload.name, "Tên nhãn", 60), color: labelColor(payload.color || "#3b82f6"), position: Math.max(-1, ...board.labels.map((label) => label.position)) + 1, createdAt: timestamp, updatedAt: timestamp };
    await writeRow(TABS.labels, record.id, workspaceId, labelValues(record));
    return record;
  });
}

export async function updateWorkflowLabel(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const record = findLabel(board, payload.labelId);
    record.name = requiredText(payload.name, "Tên nhãn", 60);
    record.color = labelColor(payload.color);
    record.updatedAt = now();
    await writeRow(TABS.labels, record.id, workspaceId, labelValues(record));
    return record;
  });
}

export async function deleteWorkflowLabel(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const record = findLabel(board, payload.labelId);
    const assignments = board.cardLabels.filter((assignment) => assignment.labelId === record.id);
    await clearRecord(TABS.labels, record.id, workspaceId);
    await Promise.all(assignments.map((assignment) => clearRecord(TABS.cardLabels, assignment.id, workspaceId)));
    await Promise.all([...new Set(assignments.map((assignment) => assignment.cardId))].map((cardId) => appendActivity(workspaceId, cardId, "LABEL_REMOVED", `Đã xoá nhãn “${record.name}”.`, "manual")));
    return { ok: true };
  });
}

export async function setWorkflowCardLabels(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const card = findCard(board, payload.cardId);
    await syncNoteLabel(workspaceId, board, card);
    const labelIds = Array.isArray(payload.labelIds) ? payload.labelIds.map((id) => text(id, 100)).filter(Boolean) : [];
    if (new Set(labelIds).size !== labelIds.length) throw new Error("Nhãn bị trùng.");
    labelIds.forEach((id) => findLabel(board, id));
    const current = board.cardLabels.filter((assignment) => assignment.cardId === card.id);
    const currentIds = new Set(current.map((assignment) => assignment.labelId));
    const targetIds = new Set(labelIds);
    const noteLabel = board.labels.find((label) => ["note", "có ghi chú"].includes(label.name.trim().toLocaleLowerCase()));
    if (card.note.trim() && noteLabel) targetIds.add(noteLabel.id);
    if (!card.note.trim() && noteLabel) targetIds.delete(noteLabel.id);
    await Promise.all(current.filter((assignment) => !targetIds.has(assignment.labelId)).map((assignment) => clearRecord(TABS.cardLabels, assignment.id, workspaceId)));
    const timestamp = now();
    for (const labelId of targetIds) {
      if (currentIds.has(labelId)) continue;
      const assignment: WorkflowCardLabel = { id: randomUUID(), workspaceId, cardId: card.id, labelId, createdAt: timestamp };
      await writeRow(TABS.cardLabels, assignment.id, workspaceId, cardLabelValues(assignment));
    }
    const oldValue = current.map((assignment) => assignment.labelId).sort().join(",");
    const newValue = [...targetIds].sort().join(",");
    if (oldValue !== newValue) await appendActivity(workspaceId, card.id, "CARD_LABELS_UPDATED", "Đã cập nhật nhãn.", "manual", oldValue, newValue);
    return { ok: true };
  });
}

export async function createWorkflowLink(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const cardId = requiredText(payload.cardId, "Thẻ", 100);
    const label = requiredText(payload.label, "Tên hiển thị");
    const url = requiredText(payload.url, "URL", 2000);
    if (!isUrl(url)) throw new Error("Link phải bắt đầu bằng http:// hoặc https://.");
    const [card, linkRows] = await Promise.all([
      readWorkflowCard(workspaceId, cardId),
      rows(TABS.links, workspaceId, { payloadIndex: 2, payloadEquals: cardId })
    ]);
    if (!card || card.id !== cardId) throw new Error("Không tìm thấy thẻ.");
    const positions = linkRows.map((row) => linkFrom(row.values).position);
    const timestamp = now();
    const record: WorkflowLink = { id: randomUUID(), workspaceId, cardId, label, url, position: Math.max(-1, ...positions) + 1, createdAt: timestamp, updatedAt: timestamp };
    await writeRow(TABS.links, record.id, workspaceId, linkValues(record));
    await appendActivity(workspaceId, card.id, "LINK_ADDED", `Đã thêm link “${record.label}”.`, "manual");
    return record;
  });
}

export async function updateWorkflowLink(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const record = board.links.find((link) => link.id === text(payload.linkId, 100));
    if (!record) throw new Error("Không tìm thấy link.");
    const url = requiredText(payload.url, "URL", 2000);
    if (!isUrl(url)) throw new Error("Link phải bắt đầu bằng http:// hoặc https://.");
    record.label = requiredText(payload.label, "Tên hiển thị"); record.url = url; record.updatedAt = now();
    await writeRow(TABS.links, record.id, workspaceId, linkValues(record));
    await appendActivity(workspaceId, record.cardId, "LINK_UPDATED", `Đã cập nhật link “${record.label}”.`, "manual");
    return record;
  });
}

export async function deleteWorkflowLink(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace(workflowScope(payload));
    const record = board.links.find((link) => link.id === text(payload.linkId, 100));
    if (!record) throw new Error("Không tìm thấy link.");
    await clearRecord(TABS.links, record.id, workspaceId);
    await appendActivity(workspaceId, record.cardId, "LINK_DELETED", `Đã xoá link “${record.label}”.`, "manual");
    return { ok: true };
  });
}

function dpSelectionSummary(selection: Selection) {
  const selected = new Set(selection.selectedIds);
  const printIds = new Set([...selection.largePrintIds, ...selection.tablePrintIds]);
  const soft = [...selected].filter((id) => !printIds.has(id)).length;
  return `${selected.size} ảnh đã chọn · Phóng 60×90: ${selection.largePrintIds.length} · Để bàn: ${selection.tablePrintIds.length} · File mềm: ${soft}`;
}

/**
 * Called only after DP Select has persisted the selection and its result spreadsheet.
 * Google Sheets has no cross-request transaction; a deterministic card id plus a server
 * queue makes the operation idempotent in warm instances, while later submissions repair
 * an interrupted write rather than creating a second logical card.
 */
export async function createOrUpdateCardFromSelection(album: Album, selection: Selection, spreadsheetUrl: string) {
  const workspaceId = getWorkflowWorkspaceId("dp");
  return serialise(workspaceId, async () => {
    const board = await boardForCurrentWorkspace("dp");
    const todo = board.lists.find((list) => list.systemKey === "TODO_INBOX");
    const waiting = board.lists.find((list) => list.systemKey === "WAITING_SELECTION");
    if (!todo) throw new Error("Workflow chưa có danh sách nhận thẻ tự động.");
    const matching = board.cards.filter((card) => card.dpSelectAlbumId === album.id);
    const existing = matching[0];
    if (existing) {
      const wasWaiting = Boolean(waiting && existing.listId === waiting.id);
      existing.weddingDate = existing.weddingDate || album.weddingDate || "";
      existing.dpSelectSubmissionId = selection.sessionId;
      // Keep the original customer submission as the work-age baseline.
      // Re-submitting choices updates the result sheet but must not reset “Ngày N”.
      existing.selectionSubmittedAt = existing.selectionSubmittedAt || selection.submittedAt;
      existing.dpSummary = dpSelectionSummary(selection);
      existing.dpAlbumNote = selection.albumNote;
      existing.dpPhotoNoteCount = Object.values(selection.photoNotes).filter(Boolean).length;
      if (wasWaiting) {
        existing.listId = todo.id;
        const todoCards = board.cards.filter((card) => card.listId === todo.id && card.id !== existing.id);
        const nextPosition = Math.max(-1, ...todoCards.map((card) => card.position)) + 1;
        const lastCard = todoCards.sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.createdAt.localeCompare(b.createdAt)).at(-1);
        existing.position = nextPosition;
        existing.orderKey = orderKeyBetween(lastCard?.orderKey) || legacyOrderKey(nextPosition);
      }
      existing.updatedAt = now();
      await writeRow(TABS.cards, existing.id, workspaceId, cardValues(existing));
      const sheetLink = board.links.find((link) => link.cardId === existing.id && link.label === "Sheet ảnh chọn");
      if (sheetLink && sheetLink.url !== spreadsheetUrl) { sheetLink.url = spreadsheetUrl; sheetLink.updatedAt = now(); await writeRow(TABS.links, sheetLink.id, workspaceId, linkValues(sheetLink)); }
      if (!sheetLink) {
        const timestamp = now();
        const link: WorkflowLink = { id: randomUUID(), workspaceId, cardId: existing.id, label: "Sheet ảnh chọn", url: spreadsheetUrl, position: Math.max(-1, ...board.links.filter((link) => link.cardId === existing.id).map((link) => link.position)) + 1, createdAt: timestamp, updatedAt: timestamp };
        await writeRow(TABS.links, link.id, workspaceId, linkValues(link));
      }
      await syncCustomerChatLink(workspaceId, board.links, existing.id, album.customerChatUrl);
      await appendActivity(workspaceId, existing.id, wasWaiting ? "CARD_MOVED_FROM_WAITING_SELECTION" : "DP_SELECT_RESUBMITTED", wasWaiting ? "Khách đã gửi ảnh chọn. Thẻ đã chuyển sang “CẦN LÀM”." : "Khách đã gửi lại danh sách ảnh chọn.", "dp_select");
      return existing;
    }
    const timestamp = now();
    const cardId = `dp_${createHash("sha256").update(`${workspaceId}:${album.id}`).digest("hex").slice(0, 24)}`;
    const nextPosition = Math.max(-1, ...board.cards.filter((item) => item.listId === todo.id).map((item) => item.position)) + 1;
    const lastCard = board.cards.filter((item) => item.listId === todo.id).sort((a, b) => a.orderKey.localeCompare(b.orderKey)).at(-1);
    const card: WorkflowCard = { id: cardId, workspaceId, listId: todo.id, title: text(album.title, 200) || "Album DP Select", note: "", weddingDate: album.weddingDate || "", photoReturnDate: "", position: nextPosition, orderKey: orderKeyBetween(lastCard?.orderKey) || legacyOrderKey(nextPosition), source: "dp_select", dpSelectAlbumId: album.id, dpSelectSubmissionId: selection.sessionId, selectionSubmittedAt: selection.submittedAt, createdAt: album.createdAt || timestamp, updatedAt: timestamp, completedAt: "", createdBy: "dp_select", dpSummary: dpSelectionSummary(selection), dpAlbumNote: selection.albumNote, dpPhotoNoteCount: Object.values(selection.photoNotes).filter(Boolean).length };
    await writeRow(TABS.cards, card.id, workspaceId, cardValues(card));
    try {
      const link: WorkflowLink = { id: randomUUID(), workspaceId, cardId: card.id, label: "Sheet ảnh chọn", url: spreadsheetUrl, position: 0, createdAt: timestamp, updatedAt: timestamp };
      await writeRow(TABS.links, link.id, workspaceId, linkValues(link));
      if (album.customerChatUrl) {
        const chatLink: WorkflowLink = { id: randomUUID(), workspaceId, cardId: card.id, label: "Nhóm chat khách", url: album.customerChatUrl, position: 1, createdAt: timestamp, updatedAt: timestamp };
        await writeRow(TABS.links, chatLink.id, workspaceId, linkValues(chatLink));
      }
      await appendActivity(workspaceId, card.id, "CARD_CREATED_FROM_DP_SELECT", "Thẻ được tạo tự động từ DP Select.", "dp_select");
      return card;
    } catch (error) {
      await clearRecord(TABS.cards, card.id, workspaceId);
      throw error;
    }
  });
}

function vietnamDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export async function notifyWorkflowReturnDates() {
  const workspaceId = getWorkflowWorkspaceId("dp");
  return serialise(workspaceId, async () => {
    await ensureDefaultLists(workspaceId);
    const board = await readBoard(workspaceId);
    const today = vietnamDate();
    let sent = 0;
    for (const card of board.cards) {
      if (!card.photoReturnDate || card.photoReturnDate !== today) continue;
      const list = board.lists.find((item) => item.id === card.listId);
      if (!list || list.systemKey === "DONE") continue;
      if (board.activities.some((item) => item.cardId === card.id && item.activityType === "WORKFLOW_RETURN_DATE_TELEGRAM" && item.newValue === today)) continue;
      const result = await sendWorkflowReturnDateTelegram({ title: card.title, returnDate: today, weddingDate: card.weddingDate, note: card.note, listName: list.name });
      if (!result.sent) continue;
      await appendActivity(workspaceId, card.id, "WORKFLOW_RETURN_DATE_TELEGRAM", `Đã gửi Telegram nhắc trả ảnh ngày ${today}.`, "manual", "", today);
      sent += 1;
    }
    return { checked: board.cards.length, sent, date: today };
  });
}

// Reserve each attempt with the app_records primary key across server instances.
export async function requestRawDownload(payload: Record<string, unknown>) {
  const workspaceId = getWorkflowWorkspaceId(workflowScope(payload));
  const cardId = requiredText(payload.cardId, "Thẻ", 100);
  const [card, links] = await Promise.all([
    readWorkflowCard(workspaceId, cardId),
    rows(TABS.links, workspaceId, { payloadIndex: 2, payloadEquals: cardId })
  ]);
  const link = links.map(row => linkFrom(row.values)).find(item => item.id === payload.linkId && item.label === "Link RAW chọn");
  const url = link && dpDriveDownloadUrl(link.url);
  if (!card || !url || url !== payload.url) throw new Error("Link RAW chọn không hợp lệ hoặc đã thay đổi. Hãy tải lại trang.");
  const key = createHash("sha256").update(JSON.stringify([workspaceId, card.dpSelectAlbumId || cardId, url])).digest("hex");
  const firstOnly = card.source === "dp_select" && card.dpSelectAlbumId && payload.synced !== true;
  let attempt = 1;
  if (!firstOnly) {
    const history = await rows(TABS.activities, workspaceId, { payloadIndex: 6, payloadEquals: key });
    for (const row of history) attempt = Math.max(attempt, position(row.values[5]) + 1);
  }
  for (let retry = 0; retry < 10; retry++, attempt++) {
    const id = `raw-download-${key}-${attempt}`;
    const activity: WorkflowActivity = {
      id, workspaceId, cardId, activityType: "RAW_DOWNLOAD", description: `Đã yêu cầu tải RAW lần ${attempt}.`,
      oldValue: String(attempt), newValue: key, actorId: "admin", actorName: "Quản trị", source: "manual", createdAt: now()
    };
    if (await insertAppRecordOnce(TABS.activities, id, activityValues(activity), workspaceId)) return { attempt };
    if (firstOnly) return { attempt: 0 };
  }
  throw new Error("Có nhiều yêu cầu tải RAW cùng lúc. Vui lòng thử lại.");
}
