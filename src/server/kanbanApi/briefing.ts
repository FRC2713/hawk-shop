import "virtual:hawk-shop/server-only";

import {
  byQueueOrder,
  machineRefusal,
  type MachineRefusal,
} from "~/lib/machineQueue";
import type {
  EquipmentWithProcesses,
  KanbanCardWithProcesses,
} from "~/server/db/types";
import { WORKFLOW_COLUMN_IDS } from "./columnTypes";

type Card = KanbanCardWithProcesses;
type Machine = Pick<
  EquipmentWithProcesses,
  "id" | "name" | "status" | "maintenance_note" | "processes"
>;

const DAY = 86_400_000;

/**
 * Why a part can't be made right now, or null. Only machines stop work: a part
 * no machine supports can still be claimed and made by hand.
 */
function blockedBy(
  card: Card,
  machines: Machine[]
): { reason: MachineRefusal; machines: string[] } | null {
  const own = machines.find((machine) => machine.id === card.machine_id);
  if (own) {
    const reason = machineRefusal(own, card);
    return reason && { reason, machines: [own.name] };
  }
  const able = machines.filter((machine) =>
    machine.processes.some((process) =>
      card.processes.some((needed) => needed.id === process.id)
    )
  );
  return able.length &&
    able.every((machine) => machine.status === "maintenance")
    ? {
        reason: "machine_needs_maintenance",
        machines: able.map((machine) => machine.name),
      }
    : null;
}

/** What needs attention on the board as of `today`, a shop day. A part can be
 * in several lists. Each list holds at most `limit` parts beside its total. */
export function buildBriefing(
  cards: Card[],
  machines: Machine[],
  {
    today,
    now,
    dueWithinDays,
    limit,
  }: { today: string; now: number; dueWithinDays: number; limit: number }
) {
  const { backlog, inProgress, review, done } = WORKFLOW_COLUMN_IDS;
  const open = cards.filter((card) => card.column_id !== done);
  const making = open.filter((card) => card.column_id !== review);
  const blocks = new Map(
    making.flatMap((card) => {
      const block = blockedBy(card, machines);
      return block ? [[card.id, block] as const] : [];
    })
  );
  const dueBy = new Date(Date.parse(today) + dueWithinDays * DAY)
    .toISOString()
    .slice(0, 10);

  const summary = (card: Card) => ({
    id: card.id,
    title: card.title,
    status_id: card.column_id,
    project: card.project?.name ?? null,
    quantity: card.quantity_to_make,
    due_date: card.due_date,
    assignee_id: card.assignee,
    machine: card.linked_machine?.name ?? null,
    processes: card.processes.map((process) => process.name),
    days_in_status: Math.max(
      0,
      Math.floor((now - Date.parse(card.date_updated)) / DAY)
    ),
  });
  const list = <T>(rows: Card[], shape: (card: Card) => T) => ({
    total: rows.length,
    items: rows.slice(0, limit).map(shape),
  });
  const byDue = (a: Card, b: Card) =>
    a.due_date!.localeCompare(b.due_date!) || a.id.localeCompare(b.id);
  const byWait = (a: Card, b: Card) =>
    a.date_updated.localeCompare(b.date_updated) || a.id.localeCompare(b.id);
  // Due dates are plain days, but older cards can hold a full timestamp.
  const dueDay = (card: Card) => card.due_date?.slice(0, 10);

  return {
    today,
    overdue: list(
      open.filter((card) => card.due_date && dueDay(card)! < today).sort(byDue),
      summary
    ),
    due_soon: list(
      open
        .filter(
          (card) =>
            card.due_date && dueDay(card)! >= today && dueDay(card)! <= dueBy
        )
        .sort(byDue),
      summary
    ),
    blocked: list(
      making.filter((card) => blocks.has(card.id)).sort(byWait),
      (card) => ({ ...summary(card), blocked_by: blocks.get(card.id)! })
    ),
    sent_back: list(
      making.filter((card) => card.review_notes.length).sort(byWait),
      (card) => ({
        ...summary(card),
        times: card.review_notes.length,
        last_reason: card.review_notes.at(-1)!.text,
      })
    ),
    waiting_for_review: list(
      open.filter((card) => card.column_id === review).sort(byWait),
      summary
    ),
    in_progress: list(
      open.filter((card) => card.column_id === inProgress).sort(byWait),
      summary
    ),
    ready_to_start: list(
      open
        .filter((card) => card.column_id === backlog && !blocks.has(card.id))
        .sort(byQueueOrder),
      summary
    ),
    machines_in_maintenance: machines
      .filter((machine) => machine.status === "maintenance")
      .map(({ id, name, maintenance_note }) => ({
        id,
        name,
        note: maintenance_note,
      })),
  };
}
