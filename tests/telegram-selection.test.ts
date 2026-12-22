import { afterEach, expect, it, vi } from "vitest";
import { sendSelectionTelegram } from "@/lib/telegram";
import type { Album } from "@/lib/types";

vi.mock("@/lib/supabase", () => ({ readAppRecords: async () => [] }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  ["2027-01-02", ["Ngày cưới: 02/01/2027"]],
  [undefined, []],
  ["", []],
  ["   ", []]
] as const)("formats the selection notification for weddingDate %s", async (weddingDate, lines) => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "test");
  vi.stubEnv("TELEGRAM_CHAT_ID", "test");
  vi.stubEnv("TELEGRAM_CHAT_IDS", "");
  const fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetchMock);

  await sendSelectionTelegram({
    album: { title: "An & Bình", weddingDate } as Album,
    selectedCount: 25, largePrintCount: 1, tablePrintCount: 2, photoNoteCount: 0,
    albumNote: "", submittedAt: "2026-12-31T20:00:00Z", isUpdate: false,
    spreadsheetUrl: "sheet", clientUrl: "album"
  });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const message: string = JSON.parse(fetchMock.mock.calls[0][1].body).text;
  expect(message.split("\n")).toEqual([
    "📸 Khách đã gửi lựa chọn ảnh", "Album: An & Bình", ...lines,
    "Đã chọn: 25 ảnh", "Phóng 60×90: 1", "Để bàn: 2",
    "Lưu ý chung: không có", "Ghi chú riêng: không có", "",
    expect.stringMatching(/^Thời gian: /), "", "Sheet ảnh chọn: sheet", "Mở album: album", ""
  ]);
});
