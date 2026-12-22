import type { WorkflowBoard, WorkflowCard } from "./types";
import { compareWorkflowDoneCards } from "./workflow-utils";

type MoveResult = { status: "saved" | "unchanged" | "changed"; card: WorkflowCard } | { status: "unknown" };

export async function resolveWorkflowMove(
  original: WorkflowCard, targetListId: string,
  write: () => Promise<WorkflowCard>, read: () => Promise<WorkflowCard | null>
): Promise<MoveResult> {
  function valid(card: WorkflowCard | null): card is WorkflowCard {
    return card?.id === original.id && card.workspaceId === original.workspaceId &&
      Boolean(card.listId && card.orderKey && card.updatedAt);
  }
  try {
    const card = await write();
    if (valid(card)) return { status: card.listId === targetListId ? "saved" : "changed", card };
  } catch { /* A lost response does not imply a failed write. */ }

  // Another server instance may still be processing the write. Retry reads only.
  let sawOriginal = false;
  for (const delay of [0, 750, 2000]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      const card = await read();
      if (!valid(card)) continue;
      if (card.listId === targetListId && original.listId !== targetListId) return { status: "saved", card };
      if (card.listId !== original.listId || card.orderKey !== original.orderKey || card.updatedAt !== original.updatedAt) {
        return { status: "changed", card };
      }
      if (sawOriginal && delay === 2000) return { status: "unchanged", card };
      sawOriginal = true;
    } catch { /* Keep the optimistic placement if verification is unavailable. */ }
  }
  return { status: "unknown" };
}

// Apply only placement fields. Other cards, local edits and deletions may have changed during the request.
export function applyWorkflowPlacement(board: WorkflowBoard, saved: WorkflowCard): WorkflowBoard {
  const current = board.cards.find((item) => item.id === saved.id);
  if (!current) return board;
  const { listId, orderKey, completedAt, position } = saved;
  const card = { ...current, listId, orderKey, completedAt, position, updatedAt: current.updatedAt > saved.updatedAt ? current.updatedAt : saved.updatedAt };
  const done = board.lists.some((list) => list.id === listId && list.systemKey === "DONE");
  const cards = board.cards.filter((item) => item.id !== card.id);
  const index = cards.findIndex((item) => item.listId === listId && (done
    ? compareWorkflowDoneCards(card, item)
    : card.orderKey.localeCompare(item.orderKey) || card.createdAt.localeCompare(item.createdAt)) < 0);
  cards.splice(index < 0 ? cards.length : index, 0, card);
  return { ...board, cards };
}
