import { afterEach, expect, it, vi } from "vitest";
import { copyReviewPhotoName } from "@/components/PhotoReviewGallery";

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  ["ATL_8078.jpg", "ATL_8078"],
  ["Ảnh cưới.v2.JPG", "Ảnh cưới.v2"],
  ["ATL_8078", "ATL_8078"],
  [".hidden", ".hidden"],
  ["ATL_8078.", "ATL_8078."]
])("copies only the final extension-free name for %s", async (name, expected) => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  expect(await copyReviewPhotoName(name)).toBe("Đã sao chép tên ảnh");
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText).toHaveBeenCalledWith(expected);
});

it("reports clipboard denial or lack of browser support", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
  expect(await copyReviewPhotoName("a.jpg")).toBe("Không thể sao chép tên ảnh");
  vi.stubGlobal("navigator", {});
  expect(await copyReviewPhotoName("b.jpg")).toBe("Không thể sao chép tên ảnh");
});
