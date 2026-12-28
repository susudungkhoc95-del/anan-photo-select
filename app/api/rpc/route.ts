import { after, NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import {
  AlbumNotFoundError,
  archiveAlbum,
  checkGoogleConnection,
  createAlbum,
  createRawSelectionFolder,
  deleteAlbum,
  getAlbum,
  getDraft,
  getSelection,
  getSettings,
  listAlbums,
  photoPage,
  photosByIds,
  refreshAlbum,
  saveDraft,
  saveSelection,
  saveSettings,
  updateAlbum,
  updateCustomerChat,
  updateRawFolder
} from "@/lib/google";
import {
  createWorkflowCard,
  createWorkflowLabel,
  requestRawDownload,
  createWorkflowLink,
  createWorkflowList,
  deleteWorkflowCard,
  deleteWorkflowLabel,
  deleteWorkflowLink,
  deleteWorkflowList,
  getWorkflowBoard,
  getWorkflowDoneCards,
  getWorkflowCard,
  getClassifierSheet,
  moveWorkflowCard,
  reorderWorkflowLists,
  setWorkflowCardLabels,
  updateWorkflowCard,
  updateWorkflowLabel,
  updateWorkflowLink,
  updateWorkflowList
} from "@/lib/workflow";

export const runtime = "nodejs";
export const maxDuration = 300;

const adminActions = new Set([
  "createAlbum",
  "refreshAlbum",
  "checkGoogleConnection",
  "listAlbums",
  "deleteAlbum",
  "archiveAlbum",
  "restoreAlbum",
  "updateRawFolder",
  "updateAlbum",
  "updateCustomerChat",
  "createRawSelectionFolder",
  "getSettings",
  "saveSettings",
  "getWorkflowBoard",
  "getWorkflowDoneCards",
  "getWorkflowCard",
  "getClassifierSheet",
  "createWorkflowList",
  "updateWorkflowList",
  "reorderWorkflowLists",
  "deleteWorkflowList",
  "createWorkflowCard",
  "updateWorkflowCard",
  "moveWorkflowCard",
  "deleteWorkflowCard",
  "createWorkflowLabel",
  "updateWorkflowLabel",
  "deleteWorkflowLabel",
  "setWorkflowCardLabels",
  "requestRawDownload",
  "createWorkflowLink",
  "updateWorkflowLink",
  "deleteWorkflowLink"
]);

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const action = String(body.action || "");
    const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
    if (adminActions.has(action) && !(await isAdmin())) {
      return NextResponse.json({ error: "Phiên quản trị đã hết hạn." }, { status: 401 });
    }
    let data: unknown;
    switch (action) {
      case "createAlbum": data = await createAlbum(payload); break;
      case "refreshAlbum": data = await refreshAlbum(payload); break;
      case "checkGoogleConnection": data = await checkGoogleConnection(); break;
      case "getAlbum": data = await getAlbum(String(payload.albumId || "")); break;
      case "listAlbums": data = await listAlbums(payload); break;
      case "getPhotoPage": data = await photoPage(payload); break;
      case "getPhotosByIds": data = await photosByIds(payload); break;
      case "saveDraft": data = await saveDraft(payload); break;
      case "getDraft": data = await getDraft(String(payload.albumId || "")); break;
      case "saveSelection": data = await saveSelection(payload); break;
      case "getSelection": data = await getSelection(String(payload.albumId || ""), payload.includeFiles !== false); break;
      case "deleteAlbum": data = await deleteAlbum(String(payload.albumId || "")); break;
      case "archiveAlbum": data = await archiveAlbum(String(payload.albumId || "")); break;
      case "restoreAlbum": data = await archiveAlbum(String(payload.albumId || ""), true); break;
      case "updateRawFolder": data = await updateRawFolder(payload); break;
      case "updateAlbum": data = await updateAlbum(payload); break;
      case "updateCustomerChat": data = await updateCustomerChat(payload); break;
      case "createRawSelectionFolder": data = await createRawSelectionFolder(String(payload.albumId || "")); break;
      case "getSettings": data = await getSettings(); break;
      case "saveSettings": data = await saveSettings(payload); break;
      case "getWorkflowBoard": data = await getWorkflowBoard(payload); break;
      case "getWorkflowCard": data = await getWorkflowCard(payload); break;
      case "getWorkflowDoneCards": data = await getWorkflowDoneCards(payload); break;
      case "getClassifierSheet": data = await getClassifierSheet(payload); break;
      case "createWorkflowList": data = await createWorkflowList(payload); break;
      case "updateWorkflowList": data = await updateWorkflowList(payload); break;
      case "reorderWorkflowLists": data = await reorderWorkflowLists(payload); break;
      case "deleteWorkflowList": data = await deleteWorkflowList(payload); break;
      case "createWorkflowCard": data = await createWorkflowCard(payload); break;
      case "updateWorkflowCard": data = await updateWorkflowCard(payload); break;
      case "moveWorkflowCard": data = await moveWorkflowCard(payload, after); break;
      case "deleteWorkflowCard": data = await deleteWorkflowCard(payload); break;
      case "createWorkflowLabel": data = await createWorkflowLabel(payload); break;
      case "updateWorkflowLabel": data = await updateWorkflowLabel(payload); break;
      case "deleteWorkflowLabel": data = await deleteWorkflowLabel(payload); break;
      case "setWorkflowCardLabels": data = await setWorkflowCardLabels(payload); break;
      case "requestRawDownload": data = await requestRawDownload(payload); break;
      case "createWorkflowLink": data = await createWorkflowLink(payload); break;
      case "updateWorkflowLink": data = await updateWorkflowLink(payload); break;
      case "deleteWorkflowLink": data = await deleteWorkflowLink(payload); break;
      default: return NextResponse.json({ error: "Tác vụ không hợp lệ." }, { status: 400 });
    }
    return NextResponse.json({ data });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Có lỗi xảy ra.";
    console.error(error);
    return NextResponse.json({ error: message }, { status: error instanceof AlbumNotFoundError ? 404 : 500 });
  }
}
