import { expect, it, vi } from "vitest";
import { requestRawDownload } from "@/lib/workflow";

const history = new Map<string, string[]>();
vi.mock("@/lib/google", () => ({ getWorkflowWorkspaceId: () => "dp" }));
vi.mock("@/lib/supabase", () => ({
  readAppRecords: async (collection: string, _: string, options: {payloadEquals: string}) => {
    if (collection === "WorkflowCards") return [{ payload: ["card", "dp", "", "", "", "", "dp_select", "album"] }];
    if (collection === "WorkflowLinks") return [{ payload: ["link", "dp", "card", "Link RAW chọn", "https://drive.google.com/drive/folders/abcdefghijk"] }];
    return [...history.values()].filter(row => row[6] === options.payloadEquals).map(payload => ({ payload }));
  },
  insertAppRecordOnce: async (_: string, id: string, payload: string[]) => {
    if (history.has(id)) return false;
    history.set(id, payload);
    return true;
  }
}));

const input = { cardId: "card", linkId: "link", url: "dpdrive://download?folder=abcdefghijk" };
it("allows one direct handoff and counts repeats only after sync", async () => {
  const results = await Promise.all([requestRawDownload(input), requestRawDownload(input)]);
  expect(results.map(r => r.attempt).sort()).toEqual([0, 1]);
  expect(await requestRawDownload(input)).toEqual({ attempt: 0 });
  expect(history.size).toBe(1);
  const synced = { ...input, synced: true };
  const repeats = await Promise.all([requestRawDownload(synced), requestRawDownload(synced)]);
  expect(repeats.map(r => r.attempt).sort()).toEqual([2, 3]);
  expect(history.size).toBe(3);
});
it("rejects a stale folder URL", async () => {
  await expect(requestRawDownload({ ...input, url: input.url + "x" })).rejects.toThrow("đã thay đổi");
});
