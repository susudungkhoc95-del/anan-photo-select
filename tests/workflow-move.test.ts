import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyWorkflowPlacement, resolveWorkflowMove } from "@/lib/workflow-move";
import type { WorkflowBoard, WorkflowCard } from "@/lib/types";
import { createWorkflowLink, getWorkflowCard, moveWorkflowCard } from "@/lib/workflow";

const db = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), archive: vi.fn(), telegram: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ readAppRecords: db.read, saveAppRecord: db.save }));
vi.mock("@/lib/google", () => ({ getWorkflowWorkspaceId: (scope: string) => scope, archiveAlbum: db.archive }));
vi.mock("@/lib/telegram", () => ({ sendWorkflowMoveTelegram: db.telegram }));

const original = { id: "card", workspaceId: "dp", listId: "doing", orderKey: "002", updatedAt: "1", createdAt: "1", completedAt: "" } as WorkflowCard;
const done = { ...original, listId: "done", orderKey: "005", updatedAt: "3", completedAt: "3" };
const lost = vi.fn().mockRejectedValue(new Error("Load failed"));
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); });

it("checks again after a stale read and never resends a lost move", async () => {
  const read = vi.fn().mockResolvedValueOnce(original).mockResolvedValue(done);
  const result = resolveWorkflowMove(original, "done", lost, read);
  await vi.runAllTimersAsync();
  expect(await result).toEqual({ status: "saved", card: done });
  expect(lost).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(2);
});

it("checks a malformed 200 response and respects a newer move", async () => {
  const newer = { ...done, listId: "other" };
  expect(await resolveWorkflowMove(original, "done", vi.fn(), async () => newer)).toEqual({ status: "changed", card: newer });
});

it("only reports unchanged after repeated confirmation", async () => {
  const read = vi.fn().mockResolvedValue(original);
  const result = resolveWorkflowMove(original, "done", lost, read);
  await vi.runAllTimersAsync();
  expect(await result).toEqual({ status: "unchanged", card: original });
  expect(read).toHaveBeenCalledTimes(3);
});

it("keeps the result unknown when reads fail or the card is missing", async () => {
  const read = vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(null).mockRejectedValue(new Error("offline"));
  const result = resolveWorkflowMove(original, "done", lost, read);
  await vi.runAllTimersAsync();
  expect(await result).toEqual({ status: "unknown" });
  expect(lost).toHaveBeenCalledTimes(1);
});

it("preserves concurrent edits, other moves and deletions while restoring order", () => {
  const board = { lists: [{ id: "done", systemKey: "DONE" }], cards: [
    { ...done, title: "edited", updatedAt: "4" },
    { ...original, id: "a", orderKey: "001" }, { ...original, id: "b", orderKey: "003" },
    { ...done, id: "new", completedAt: "5" }, { ...done, id: "old", completedAt: "2" }
  ] } as WorkflowBoard;
  const reverted = applyWorkflowPlacement(board, original);
  expect(reverted.cards.map(c => c.id)).toEqual(["a", "card", "b", "new", "old"]);
  expect(reverted.cards[1]).toMatchObject({ title: "edited", updatedAt: "4" });
  expect(applyWorkflowPlacement(reverted, done).cards.filter(c => c.listId === "done").map(c => c.id)).toEqual(["new", "card", "old"]);
  expect(applyWorkflowPlacement(board, { ...done, id: "deleted" })).toBe(board);
});

function mockRecords() {
  const lists = ["TODO_INBOX", "IN_PROGRESS", "DONE", "WAITING_SELECTION"].map((key, i) => ({
    payload: [["todo", "doing", "done", "waiting"][i], "dp", key, String(i), key]
  }));
  let payload = ["card", "dp", "doing", "Album", "", "0", "dp_select", "album", "", "", "1", "1", "", "", "", "", "", "", "", "002"];
  db.read.mockImplementation(async (table, scope, options) => {
    if (table === "WorkflowLists") return lists;
    if (options.payloadIndex === 0) return [{ payload }];
    return [];
  });
  db.save.mockImplementation(async (table, id, values) => { if (table === "WorkflowCards") payload = values; });
}

it("archives, logs and schedules exactly one Telegram after saving, without scanning DONE", async () => {
  mockRecords();
  const after = vi.fn();
  const move = { cardId: "card", sourceListId: "doing", targetListId: "done" };
  const saved = await moveWorkflowCard(move, after);
  expect(saved.completedAt).toBeTruthy();
  expect(db.save.mock.calls.map(call => call[0])).toEqual(["WorkflowCards", "WorkflowActivities"]);
  expect(db.archive).toHaveBeenCalledWith("album");
  expect(db.telegram).not.toHaveBeenCalled();
  expect(db.read.mock.calls.filter(call => call[0] === "WorkflowCards")).toHaveLength(1);
  expect(await getWorkflowCard(move)).toEqual(saved);
  expect(db.read).toHaveBeenLastCalledWith("WorkflowCards", "dp", { payloadIndex: 0, payloadEquals: "card", limit: 1 });
  await moveWorkflowCard(move, after);
  expect(db.save).toHaveBeenCalledTimes(2);
  expect(after).toHaveBeenCalledTimes(1);
  await after.mock.calls[0][0]();
  expect(db.telegram).toHaveBeenCalledTimes(1);
  await moveWorkflowCard({ cardId: "card", sourceListId: "done", targetListId: "doing" }, after);
  expect(db.archive).toHaveBeenLastCalledWith("album", true);
});

it("does not notify Telegram for SHOW", async () => {
  mockRecords();
  const after = vi.fn();
  await moveWorkflowCard({ scope: "show", cardId: "card", targetListId: "done" }, after);
  expect(after).not.toHaveBeenCalled();
});

it("verifies a saved card after a subsequent archive error without repeating the write", async () => {
  mockRecords();
  db.archive.mockRejectedValueOnce(new Error("archive unavailable"));
  const after = vi.fn();
  const payload = { cardId: "card", targetListId: "done" };
  const result = await resolveWorkflowMove(original, "done",
    () => moveWorkflowCard(payload, after), () => getWorkflowCard(payload));
  expect(result.status).toBe("saved");
  expect(db.save).toHaveBeenCalledTimes(1);
  expect(db.archive).toHaveBeenCalledTimes(1);
  expect(after).not.toHaveBeenCalled();
});

it("leaves space before a legacy zero key when reindexing an active list", async () => {
  mockRecords();
  const read = db.read.getMockImplementation()!;
  db.read.mockImplementation(async (table, scope, options) => options?.payloadIndex === 2
    ? [{ payload: ["first", "dp", "todo", "First", "", "0", "manual"] }]
    : read(table, scope, options));
  const saved = await moveWorkflowCard({ cardId: "card", targetListId: "todo" }, vi.fn());
  expect(Number(saved.orderKey)).toBeGreaterThan(0);
  expect(saved.orderKey < db.save.mock.calls[0][2][19]).toBe(true);
});

it("adds a link using only the target card and its links", async () => {
  mockRecords();
  const read = db.read.getMockImplementation()!;
  db.read.mockImplementation(async (table, scope, options) => table === "WorkflowLinks"
    ? [{ payload: ["old", "dp", "card", "Old", "https://example.org", "5"] }]
    : read(table, scope, options));
  const link = await createWorkflowLink({ cardId: "card", label: "Chat", url: "https://example.com" });
  expect(link.position).toBe(6);
  expect(db.read).toHaveBeenCalledTimes(2);
  expect(db.read).toHaveBeenCalledWith("WorkflowLinks", "dp", { payloadIndex: 2, payloadEquals: "card" });
  expect(db.save.mock.calls.map(call => call[0])).toEqual(["WorkflowLinks", "WorkflowActivities"]);
});
