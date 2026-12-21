import type { KanbanColumn } from "~/server/kanbanApi/columnTypes";
import { isWorkflowColumn } from "~/server/kanbanApi/columnTypes";

export function stationStatuses(columns: KanbanColumn[]) {
  const options = columns.filter((c) => c.id !== "done" && c.id !== "review");
  if (
    !options.some(
      (c) =>
        !isWorkflowColumn(c.id) && c.title.trim().toLowerCase() === "blocked"
    )
  ) {
    let id = "blocked";
    while (columns.some((c) => c.id === id)) id += "-station";
    options.push({ id, title: "Blocked", position: columns.length });
  }
  return options;
}
