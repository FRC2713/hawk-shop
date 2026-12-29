import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBriefing } from "../src/server/kanbanApi/briefing";
import type { KanbanCardWithProcesses } from "../src/server/db/types";

const now = Date.parse("2027-01-10T18:00:00.000Z");
const process = (id: string) => ({ id, name: id }) as never;
const card = (id: string, extra: object = {}) =>
  ({
    id,
    title: id,
    column_id: "backlog",
    project: { id: "p", name: "Climber", archived_at: null },
    quantity_to_make: 1,
    due_date: null,
    assignee: null,
    machine_id: null,
    linked_machine: null,
    queue_position: null,
    processes: [process("mill")],
    review_notes: [],
    date_created: "2027-01-01T00:00:00.000Z",
    date_updated: "2027-01-08T00:00:00.000Z",
    ...extra,
  }) as unknown as KanbanCardWithProcesses;
const machine = (id: string, processes: string[], status: string | null) => ({
  id,
  name: id,
  status,
  maintenance_note: status && "Spindle noise",
  processes: processes.map(process),
});
const brief = (
  cards: KanbanCardWithProcesses[],
  machines: ReturnType<typeof machine>[] = [],
  options: object = {}
) =>
  buildBriefing(cards, machines, {
    today: "2027-01-10",
    now,
    dueWithinDays: 7,
    limit: 15,
    ...options,
  });
const ids = (list: { items: { id: string }[] }) =>
  list.items.map((item) => item.id);

test("due dates split at today and the window's last day, and ignore Done", () => {
  const due = (id: string, due_date: string, column_id = "backlog") =>
    card(id, { due_date, column_id });
  const result = brief([
    due("late", "2027-01-09"),
    due("later", "2027-01-08", "review"),
    due("today", "2027-01-10"),
    due("stamped", "2027-01-10T05:00:00.000Z"),
    due("edge", "2027-01-17"),
    due("beyond", "2027-01-18"),
    due("finished", "2027-01-01", "done"),
  ]);
  assert.deepEqual(ids(result.overdue), ["later", "late"]);
  assert.deepEqual(ids(result.due_soon), ["today", "stamped", "edge"]);
});

test("a part is blocked only when no machine for it can run", () => {
  const down = machine("router", ["mill"], "maintenance");
  const up = machine("cnc", ["mill"], null);
  const waiting = card("waiting");
  const own = card("own", { machine_id: "router" });
  const hand = card("hand", { processes: [process("deburr")] });
  const started = card("started", {
    machine_id: "router",
    column_id: "in-progress",
  });
  const reviewed = card("reviewed", {
    machine_id: "router",
    column_id: "review",
  });
  const cards = [waiting, own, hand, started, reviewed];
  const stuck = brief(cards, [down]);
  assert.deepEqual(ids(stuck.blocked).sort(), ["own", "started", "waiting"]);
  assert.deepEqual(stuck.blocked.items[0]!.blocked_by, {
    reason: "machine_needs_maintenance",
    machines: ["router"],
  });
  assert.deepEqual(ids(stuck.ready_to_start), ["hand"]);
  assert.deepEqual(stuck.machines_in_maintenance, [
    { id: "router", name: "router", note: "Spindle noise" },
  ]);
  const eased = brief(cards, [down, up]);
  assert.deepEqual(ids(eased.blocked).sort(), ["own", "started"]);
  assert.deepEqual(ids(eased.ready_to_start).sort(), ["hand", "waiting"]);
});

test("sent back parts carry the latest reason until they return to review", () => {
  const review_notes = [{ text: "Too short" }, { text: "Hole is off" }];
  const result = brief([
    card("back", { review_notes }),
    card("resubmitted", { review_notes, column_id: "review" }),
  ]);
  assert.deepEqual(ids(result.sent_back), ["back"]);
  assert.equal(result.sent_back.items[0]!.times, 2);
  assert.equal(result.sent_back.items[0]!.last_reason, "Hole is off");
  assert.deepEqual(ids(result.waiting_for_review), ["resubmitted"]);
  assert.equal(result.waiting_for_review.items[0]!.days_in_status, 2);
});

test("lists are capped but totals are not", () => {
  const result = brief([card("a"), card("b"), card("c")], [], { limit: 2 });
  assert.deepEqual(ids(result.ready_to_start), ["a", "b"]);
  assert.equal(result.ready_to_start.total, 3);
});
