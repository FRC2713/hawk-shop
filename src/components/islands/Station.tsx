import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowRight,
  Ban,
  Check,
  CircleDashed,
  CirclePause,
  Ellipsis,
  LogOut,
  Play,
  Plus,
  UserPlus,
  X,
  Activity,
  ArrowRightLeft,
} from "lucide-react";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { StationPicture, StationTask } from "./StationTask";
import { Workflow } from "./Workflow";
import { ErrorMessage } from "~/components/mfg/ErrorDisplay";
import { equipmentQuery } from "~/lib/api/equipment";
import {
  kanbanCardsQuery,
  kanbanColumnsQuery,
  type KanbanCardWithProcesses as Part,
} from "~/lib/api/kanban";
import { usersQuery } from "~/lib/api/users";
import {
  stationRosterQuery,
  pickStationMember,
  removeStationMember,
} from "~/lib/api/stationRoster";
import { queryKeys } from "~/lib/api/keys";
import { apiFetch } from "~/lib/api/client";
import { machineStatusLabels, type EquipmentListItem } from "~/lib/equipment";
import { machineRefusal, byQueueOrder } from "~/lib/machineQueue";
import { stationStatuses } from "~/lib/station";

const refresh = { refetchInterval: 180000, refetchIntervalInBackground: true };

function StationHeader({ machine }: { machine?: EquipmentListItem }) {
  const id = machine?.id ?? "";
  const client = useQueryClient();
  const roster = useQuery({
    ...stationRosterQuery(id),
    ...refresh,
    enabled: !!machine,
  });
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const users = useQuery({ ...usersQuery(), enabled: open });
  const change = useMutation({
    mutationFn: ({ userId, remove }: { userId: string; remove: boolean }) =>
      (remove ? removeStationMember : pickStationMember)(id, userId),
    onSuccess: (result, { remove }) => {
      client.setQueryData(queryKeys.kanban.stationRoster(id), result);
      if (!remove) {
        setOpen(false);
        setSearch("");
      }
    },
  });
  const available = users.data?.filter(
    (u) =>
      u.name?.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()) &&
      !roster.data?.members.some((m) => m.onshape_user_id === u.onshape_user_id)
  );
  return (
    <>
      <header className="station-header">
        <div className="station-heading">
          <img
            src="/brand/2713-white.svg"
            alt="Red Hawk Robotics 2713"
            width="83"
            height="24"
          />
          <div>
            {machine?.location && <p>{machine.location}</p>}
            <h1>{machine?.name || "Choose a station"}</h1>
          </div>
        </div>
        {machine ? (
          <button
            className="station-control station-checkin"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
              setSearch("");
            }}
          >
            {open ? <X /> : <UserPlus />}
            {open ? "Cancel" : "Check in"}
          </button>
        ) : (
          <a className="station-control station-checkin" href="/equipment">
            Equipment
          </a>
        )}
      </header>
      {machine && (
        <section aria-label="Station check-in" className="station-attendance">
          {!!roster.data?.members.length && (
            <div className="station-line">
              <h2>Checked in</h2>
              {roster.data.members.map((m) => (
                <button
                  key={m.onshape_user_id}
                  className="station-control"
                  disabled={change.isPending}
                  aria-label={`Check out ${m.name}`}
                  onClick={() =>
                    change.mutate({ userId: m.onshape_user_id, remove: true })
                  }
                >
                  {m.name}
                  <LogOut size={18} />
                </button>
              ))}
            </div>
          )}
          {open && (
            <div className="station-line">
              <input
                autoFocus
                className="station-control"
                aria-label="Find your name"
                placeholder="Find your name"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setOpen(false);
                }}
              />
              {available?.slice(0, 12).map((u) => (
                <button
                  key={u.onshape_user_id}
                  className="station-control"
                  disabled={change.isPending}
                  onClick={() =>
                    change.mutate({ userId: u.onshape_user_id, remove: false })
                  }
                >
                  {u.name}
                </button>
              ))}
              {available && available.length > 12 && (
                <span>Type to find more names.</span>
              )}
              {available?.length === 0 && (
                <span>No matching members available.</span>
              )}
              {users.isPending && <span role="status">Loading names…</span>}
              {users.error && <ErrorMessage error={users.error} />}
            </div>
          )}
          {roster.error && <ErrorMessage error={roster.error} />}
          {change.error && <ErrorMessage error={change.error} />}
        </section>
      )}
    </>
  );
}

type Action =
  | { action: "status"; status: string }
  | { action: "move"; machineId: string | null }
  | { action: "add" };
function MachineStation({
  machine,
  machines,
  cards,
}: {
  machine: EquipmentListItem;
  machines: EquipmentListItem[];
  cards: Part[];
}) {
  const client = useQueryClient();
  const columns = useQuery({ ...kanbanColumnsQuery(), ...refresh });
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);
  const maintenance = machine.machine_status === "needs-maintenance";
  const options = stationStatuses(columns.data ?? []);
  const blocked = options.find(
    (c) => c.title.trim().toLowerCase() === "blocked"
  );
  const queue = cards
    .filter((c) => c.machine_id === machine.id)
    .sort(
      (a, b) =>
        Number(b.column_id === "in-progress") -
          Number(a.column_id === "in-progress") || byQueueOrder(a, b)
    );
  const available = cards
    .filter(
      (c) =>
        !c.machine_id &&
        c.column_id === "backlog" &&
        !machineRefusal(machine, c) &&
        c.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
    )
    .sort(byQueueOrder);
  const update = useMutation({
    mutationFn: ({ part, action }: { part: Part; action: Action }) =>
      apiFetch(`/api/equipment/${encodeURIComponent(machine.id)}/work`, {
        method: "PATCH",
        json: { cardId: part.id, fromStatus: part.column_id, ...action },
        fallbackError: "Could not update work",
      }),
    onSuccess: () => {
      setDetailId(null);
      setAdding(false);
      setSearch("");
    },
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.kanban.cards() }),
        client.invalidateQueries({ queryKey: queryKeys.equipment.all() }),
        client.invalidateQueries({ queryKey: queryKeys.kanban.columns() }),
      ]),
  });
  return (
    <>
      {maintenance && (
        <aside className="station-warning">
          <strong>Do not use · Needs maintenance</strong>
          <p>{machine.maintenance_note || "Check with a mentor."}</p>
          {machine.maintenance_reported_by && (
            <p>Reported by {machine.maintenance_reported_by}</p>
          )}
        </aside>
      )}
      <section className="station-work" aria-label="Work queue">
        <div className="station-line">
          <h2>
            Work queue <span className="brand-figures">{queue.length}</span>
          </h2>
          {!maintenance && (
            <button
              className="station-control"
              aria-expanded={adding}
              onClick={() => setAdding(!adding)}
            >
              {adding ? <X /> : <Plus />}
              {adding ? "Cancel" : "Add work"}
            </button>
          )}
        </div>
        {adding && !maintenance && (
          <div className="station-line">
            <input
              className="station-control"
              autoFocus
              aria-label="Find unassigned work"
              placeholder="Find unassigned work"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {available.map((part) => (
              <button
                key={part.id}
                className="station-control"
                disabled={update.isPending}
                onClick={() =>
                  update.mutate({ part, action: { action: "add" } })
                }
              >
                {part.title}
              </button>
            ))}
            {!available.length && <p>No matching unassigned parts.</p>}
          </div>
        )}
        {update.error && <ErrorMessage error={update.error} />}
        {columns.error && <ErrorMessage error={columns.error} />}
        {!queue.length && <p>No work assigned to this station.</p>}
        <ol>
          {queue.map((part, index) => {
            const running = part.column_id === "in-progress";
            const paused = part.column_id === blocked?.id;
            const queued = part.column_id === "backlog";
            const status = options.find((c) => c.id === part.column_id);
            const setStatus = (status: string) =>
              update.mutate({ part, action: { action: "status", status } });
            const busy = update.isPending || !columns.data;
            const destinations = machines.filter(
              (m) => m.id !== machine.id && !machineRefusal(m, part)
            );
            const otherStatuses = options.filter(
              (c) =>
                c.id !== part.column_id &&
                c.id !== blocked?.id &&
                c.id !== "in-progress"
            );
            const primary = running
              ? "Send to review"
              : paused
                ? "Resume"
                : "Start";
            return (
              <li
                key={part.id}
                className="station-row"
                data-state={
                  running ? "running" : paused ? "blocked" : "waiting"
                }
              >
                <span className="station-index brand-figures">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <div className="station-part">
                  <h3>{part.title}</h3>
                  <p>
                    {part.project?.name && <>{part.project.name} · </>}Qty{" "}
                    <span className="brand-figures">
                      {part.quantity_to_make ?? "?"}
                    </span>
                  </p>
                  {running && (
                    <>
                      <div className="station-current-image">
                        <StationPicture card={part} />
                      </div>
                      {part.content && (
                        <p className="station-current-notes">{part.content}</p>
                      )}
                    </>
                  )}
                  {!!part.review_notes?.length && (
                    <p className="station-task-review-flag">
                      Sent back: check feedback before continuing.
                    </p>
                  )}
                  <StationTask
                    id={part.id}
                    title={part.title}
                    sop={machine.documentation_url}
                  />
                </div>
                <span
                  className="station-state"
                  aria-label={`Status for ${part.title}`}
                >
                  {running ? <Activity /> : paused ? <Ban /> : <CircleDashed />}
                  {queued ? "Queued" : (status?.title ?? "…")}
                </span>
                <div className="station-actions">
                  <button
                    className="station-control station-next"
                    disabled={busy || (!running && maintenance)}
                    aria-label={`${primary} · ${part.title}`}
                    onClick={() =>
                      setStatus(running ? "review" : "in-progress")
                    }
                  >
                    {running ? <Check /> : <Play />}
                    {primary}
                  </button>
                  {!paused && blocked && (
                    <button
                      className="station-control station-block"
                      disabled={busy}
                      aria-label={`Block · ${part.title}`}
                      onClick={() => setStatus(blocked.id)}
                    >
                      <CirclePause />
                      Block
                    </button>
                  )}
                  <Dialog.Root
                    open={detailId === part.id}
                    onOpenChange={(open) => {
                      setDetailId(open ? part.id : null);
                      update.reset();
                    }}
                  >
                    <Dialog.Trigger
                      className="station-control station-more"
                      aria-label={`More options for ${part.title}`}
                      disabled={update.isPending}
                    >
                      <Ellipsis />
                    </Dialog.Trigger>
                    <Dialog.Portal>
                      <Dialog.Overlay className="station-shade" />
                      <Dialog.Content
                        className="station-details"
                        aria-describedby={undefined}
                      >
                        <div className="station-line">
                          <Dialog.Title>{part.title}</Dialog.Title>
                          <Dialog.Close
                            className="station-control"
                            aria-label="Close"
                          >
                            <X />
                          </Dialog.Close>
                        </div>
                        {part.content && <p>{part.content}</p>}
                        {!!otherStatuses.length && (
                          <>
                            <h3>Change status</h3>
                            <div className="station-line">
                              {otherStatuses.map((c) => (
                                <button
                                  className="station-control"
                                  disabled={busy}
                                  key={c.id}
                                  onClick={() => setStatus(c.id)}
                                >
                                  {c.id === "backlog"
                                    ? "Return to queue"
                                    : c.title}
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                        {(!!destinations.length || queued) && (
                          <>
                            <h3>Move work</h3>
                            <div className="station-line">
                              {destinations.map((m) => (
                                <button
                                  className="station-control"
                                  disabled={busy}
                                  key={m.id}
                                  onClick={() =>
                                    update.mutate({
                                      part,
                                      action: {
                                        action: "move",
                                        machineId: m.id,
                                      },
                                    })
                                  }
                                >
                                  <ArrowRight />
                                  {m.name}
                                </button>
                              ))}
                              {queued && (
                                <button
                                  className="station-control"
                                  disabled={busy}
                                  onClick={() =>
                                    update.mutate({
                                      part,
                                      action: {
                                        action: "move",
                                        machineId: null,
                                      },
                                    })
                                  }
                                >
                                  Remove from station
                                </button>
                              )}
                            </div>
                          </>
                        )}
                        {update.error && <ErrorMessage error={update.error} />}
                      </Dialog.Content>
                    </Dialog.Portal>
                  </Dialog.Root>
                </div>
              </li>
            );
          })}
        </ol>
      </section>
      <div className="station-line station-footer">
        <a href="/station">
          <ArrowRightLeft size={18} />
          Change station
        </a>
        <a href={`/equipment/${encodeURIComponent(machine.id)}`}>
          Equipment details
        </a>
        {machine.documentation_url && (
          <a
            href={machine.documentation_url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open SOP
          </a>
        )}
      </div>
    </>
  );
}
export function StationContent({ machineId }: { machineId: string | null }) {
  const equipment = useQuery({ ...equipmentQuery(), ...refresh });

  const work = useQuery({ ...kanbanCardsQuery(), ...refresh });
  const cards = work.data?.filter(
    (c) => c.column_id !== "review" && c.column_id !== "done"
  );
  const machine = equipment.data?.find((item) => item.id === machineId);
  const machines = equipment.data
    ?.slice()
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <main className="station-screen">
      <StationHeader key={machineId} machine={machine} />
      {equipment.error && <ErrorMessage error={equipment.error} />}
      {(equipment.isPending || work.isPending) && (
        <p role="status">Loading station…</p>
      )}
      {machineId && equipment.isSuccess && !machine && (
        <p role="alert">Station not found. Choose an available machine.</p>
      )}
      {!machine && machines && (
        <nav
          id="station-picker"
          aria-label="Stations"
          className="station-picker"
        >
          {machines.map((item) => (
            <a
              className="station-control station-option"
              data-status={item.machine_status}
              href={`/station/${encodeURIComponent(item.id)}`}
              key={item.id}
              aria-current={item.id === machineId ? "page" : undefined}
            >
              <strong>{item.name}</strong>
              {item.location && <span>{item.location}</span>}
              <span className="station-status">
                {machineStatusLabels[item.machine_status]}
                {item.machine_status !== "needs-maintenance" && (
                  <>
                    {" "}
                    ·{" "}
                    <span className="brand-figures">
                      {cards?.filter((c) => c.machine_id === item.id).length ??
                        "…"}
                    </span>{" "}
                    queued
                  </>
                )}
              </span>
            </a>
          ))}
          {!machines.length && (
            <p>
              No equipment yet. <a href="/equipment/new">Add equipment</a> to
              create a station.
            </p>
          )}
        </nav>
      )}
      {work.error && <ErrorMessage error={work.error} />}
      {machine && machines && cards && (
        <MachineStation
          key={machine.id}
          machine={machine}
          machines={machines}
          cards={cards}
        />
      )}
    </main>
  );
}

export default function Station(props: { machineId: string | null }) {
  return (
    <Workflow>
      <StationContent {...props} />
    </Workflow>
  );
}
