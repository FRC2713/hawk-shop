import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { requireSessionActor } from "~/lib/sessionActor";
import { stationStatuses } from "~/lib/station";
import { kanbanConfig } from "~/server/db/schema";
import { publishKanbanEvent } from "~/server/events/bus";
import { updateCard } from "~/server/kanbanApi/cards";
import { CONFIG_ID } from "~/server/kanbanApi/config";
import { requireMachineCanTake } from "~/server/kanbanApi/machines";
import { WrongStatusError } from "~/server/kanbanApi/workflow";
import { InvalidWorkflowInputError } from "~/server/kanbanApi/workflowErrors";
import { workflowErrorResponse } from "~/server/kanbanApi/workflowResponses";

export const PATCH: APIRoute = async ({ request, params }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  try {
    const body = await request.json().catch(() => null);
    const machineId = params.id!;
    if (typeof body?.cardId !== "string" || !body.cardId)
      throw new InvalidWorkflowInputError("Choose a part");
    let addedColumn = false;
    const card = await updateCard(
      body.cardId,
      (current, tx) => {
        const adding = body.action === "add";
        if (
          current.machine_id !== (adding ? null : machineId) ||
          current.column_id !== body.fromStatus ||
          ["review", "done"].includes(current.column_id)
        )
          throw new WrongStatusError(
            [current.id],
            "This part moved. Check the updated queue."
          );
        if (adding && current.column_id === "backlog")
          return { machine_id: machineId };
        if (
          body.action === "move" &&
          ((body.machineId === null && current.column_id === "backlog") ||
            typeof body.machineId === "string")
        )
          return { machine_id: body.machineId };
        if (body.action !== "status")
          throw new InvalidWorkflowInputError("Choose a station action");
        const { columns } = tx
          .select()
          .from(kanbanConfig)
          .where(eq(kanbanConfig.id, CONFIG_ID))
          .get()!;
        const status = stationStatuses(columns).find(
          (c) => c.id === body.status
        );
        if (body.status === "review" && current.column_id === "in-progress")
          return { column_id: "review" };
        if (!status)
          throw new InvalidWorkflowInputError("Choose a valid status");
        if (status.id === "in-progress")
          requireMachineCanTake(tx, machineId, [current.id]);
        // Install Blocked on first use in the same transaction as the move.
        if (!columns.some((c) => c.id === status.id)) {
          const next = [...columns];
          next.splice(
            next.findIndex((c) => c.id === "review"),
            0,
            status
          );
          tx.update(kanbanConfig)
            .set({ columns: next.map((c, position) => ({ ...c, position })) })
            .where(eq(kanbanConfig.id, CONFIG_ID))
            .run();
          addedColumn = true;
        }
        return { column_id: status.id };
      },
      actor
    );
    if (addedColumn)
      publishKanbanEvent({ table: "kanban_config", action: "update" });
    return Response.json({ card });
  } catch (error) {
    return workflowErrorResponse("STATION WORK", error);
  }
};
