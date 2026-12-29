import "virtual:hawk-shop/server-only";

import { eq, inArray } from "drizzle-orm";
import { machineRefusal } from "~/lib/machineQueue";
import type { SessionActor } from "~/lib/sessionActor";
import { db } from "~/server/db/client";
import {
  kanbanCardProcesses,
  kanbanCards,
  processes,
} from "~/server/db/schema";
import type { KanbanCardWithProcesses } from "~/server/db/types";
import { getCards, updateCard } from "./cards";
import { WORKFLOW_COLUMN_IDS } from "./columnTypes";
import { findMachine } from "./machines";
import {
  CardNotFoundError,
  InvalidWorkflowInputError,
  MachineLacksProcessError,
} from "./workflowErrors";

export interface PartEdits {
  /** ISO `yyyy-MM-dd`, or null for no due date. */
  dueDate?: string | null;
  quantity?: number;
  /** The submitter's notes, replaced whole. Null or blank clears them. */
  notes?: string | null;
  projectId?: string;
  /** Replaces every process the part needs. */
  processIds?: string[];
}

/**
 * Change what a released part asks for, all or nothing. Status, machine and
 * assignee belong to the workflow actions. New processes must still include
 * one the part's machine can do while the part is waiting or being made.
 */
export async function editPart(
  cardId: string,
  edits: PartEdits,
  actor: SessionActor
): Promise<KanbanCardWithProcesses> {
  const processIds = edits.processIds && [...new Set(edits.processIds)];
  if (Object.values(edits).every((value) => value === undefined))
    throw new InvalidWorkflowInputError("Choose something to change");
  if (processIds) {
    if (!processIds.length)
      throw new InvalidWorkflowInputError("Pick at least one process");
    const known = db
      .select({ id: processes.id })
      .from(processes)
      .where(inArray(processes.id, processIds))
      .all();
    if (known.length !== processIds.length)
      throw new InvalidWorkflowInputError("Choose existing processes");
  }
  if (
    !db
      .select({ id: kanbanCards.id })
      .from(kanbanCards)
      .where(eq(kanbanCards.id, cardId))
      .get()
  )
    throw new CardNotFoundError([cardId]);

  await updateCard(
    cardId,
    {
      ...(edits.dueDate !== undefined && { due_date: edits.dueDate }),
      ...(edits.quantity !== undefined && { quantity_to_make: edits.quantity }),
      ...(edits.notes !== undefined && { content: edits.notes }),
      ...(edits.projectId !== undefined && { project_id: edits.projectId }),
    },
    actor,
    (tx, card) => {
      if (!processIds) return;
      const making =
        card.column_id !== WORKFLOW_COLUMN_IDS.review &&
        card.column_id !== WORKFLOW_COLUMN_IDS.done;
      const machine = card.machine_id && findMachine(tx, card.machine_id);
      if (
        making &&
        machine &&
        machineRefusal(
          // Maintenance stops new assignments, not edits to a part already there.
          { status: null, processes: machine.processes },
          { processes: processIds.map((id) => ({ id })) }
        )
      )
        throw new MachineLacksProcessError(machine.name, [cardId]);
      tx.delete(kanbanCardProcesses)
        .where(eq(kanbanCardProcesses.card_id, cardId))
        .run();
      tx.insert(kanbanCardProcesses)
        .values(
          processIds.map((process_id) => ({ card_id: cardId, process_id }))
        )
        .run();
    }
  );

  const result = await getCards();
  if (result.error) throw new Error(result.error);
  const card = result.cards.find((row) => row.id === cardId);
  if (!card) throw new CardNotFoundError([cardId]);
  return card;
}
