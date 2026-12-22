import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Minus, Plus, RefreshCw, Search } from "lucide-react";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ErrorDisplay, ErrorMessage } from "~/components/mfg/ErrorDisplay";
import { PartNumberInput } from "~/components/mfg/PartNumberInput";
import { ProcessChips } from "~/components/mfg/processes/ProcessChips";
import { ProjectPicker } from "~/components/mfg/ProjectPicker";
import { ReleaseIssues } from "~/components/mfg/ReleaseIssues";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import { queryKeys, releasePanelQuery, releaseParts } from "~/lib/api";
import type { PanelPart, ReleasePanelData } from "~/lib/releasePanel";
import { cn } from "~/lib/utils";
import { buildPartsSearch } from "./utils/partsSearch";
import type { PartsPageSearchParams } from "./utils/types";

/** What the member changed from the suggestion. */
type Edit = { processIds?: string[]; quantity?: number };
type Process = ReleasePanelData["processes"][number];

const plural = (count: number) => `${count} part${count === 1 ? "" : "s"}`;
const hasError = (part: PanelPart) =>
  part.issues.some((issue) => issue.severity === "error");

/**
 * The panel beside a Part Studio. Each part arrives with its processes,
 * quantity and project filled in, so releasing one is a single click and
 * releasing all is two. What a part still needs is asked for on its own row.
 */
export function ReleasePanel({
  scope,
  initialData,
}: {
  scope: PartsPageSearchParams;
  initialData?: ReleasePanelData;
}) {
  const queryClient = useQueryClient();
  const panel = useQuery({ ...releasePanelQuery(scope), initialData });
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [chosenProject, setChosenProject] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState("");
  const [search, setSearch] = useState("");
  const [projectMissing, setProjectMissing] = useState(false);
  const settings = useRef<HTMLDivElement>(null);
  const dueId = useId();

  const data = panel.data;
  const parts = data?.parts;
  const processes = data?.processes ?? [];
  const projectId = chosenProject ?? data?.projectId ?? null;
  const canRelease = scope.instanceType !== "m";

  const index = useMemo(() => buildPartsSearch(parts ?? []), [parts]);
  const found = useMemo(() => index.search(search), [index, search]);

  const processesOf = (part: PanelPart) =>
    edits[part.partId]?.processIds ?? part.suggestion.processIds;
  const quantityOf = (part: PanelPart) =>
    edits[part.partId]?.quantity ?? part.suggestion.quantity;
  const edit = (partIds: string[], change: Edit) =>
    setEdits((previous) => ({
      ...previous,
      ...Object.fromEntries(
        partIds.map((id) => [id, { ...previous[id], ...change }])
      ),
    }));

  const release = useMutation({
    mutationFn: (chosen: PanelPart[]) =>
      releaseParts({
        documentId: scope.documentId,
        instanceType: scope.instanceType,
        instanceId: scope.instanceId,
        elementId: scope.elementId,
        projectId: projectId!,
        dueDate: dueDate || undefined,
        parts: chosen.map((part) => ({
          partId: part.partId,
          quantity: quantityOf(part),
          processIds: processesOf(part),
          again: part.released ? true : undefined,
        })),
      }),
    onSuccess: ({ results, createdVersion }) => {
      const done = results.filter((result) => !result.error);
      setFailures(
        Object.fromEntries(
          results.flatMap(({ partId, error }) =>
            error ? [[partId, error]] : []
          )
        )
      );
      const finished = new Set(done.map((result) => result.partId));
      setSelected(
        (previous) => new Set([...previous].filter((id) => !finished.has(id)))
      );
      setEdits((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(([id]) => !finished.has(id))
        )
      );
      if (done.length)
        toast.success(`Released ${plural(done.length)}`, {
          description: createdVersion
            ? `From new version “${createdVersion.name}”`
            : undefined,
        });
    },
    // Even a failed request may have released something.
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.onshape.releasePanel(scope),
      }),
  });

  function submit(chosen: PanelPart[]) {
    if (!projectId) {
      setProjectMissing(true);
      settings.current?.scrollIntoView({ block: "nearest" });
      settings.current?.querySelector("button")?.focus();
      return;
    }
    release.mutate(chosen);
  }

  if (panel.isPending)
    return (
      <main className="space-y-2 p-3" aria-busy="true">
        <p className="sr-only" role="status">
          Loading parts from Onshape
        </p>
        {Array.from({ length: 6 }, (_, row) => (
          <Skeleton key={row} className="h-20 w-full" />
        ))}
      </main>
    );
  if (!parts)
    return (
      <main className="space-y-3 p-3">
        <ErrorDisplay error={panel.error ?? "Failed to load parts"} />
        <Button variant="outline" onClick={() => panel.refetch()}>
          Try again
        </Button>
      </main>
    );

  const ready = found.filter((part) => !part.released && !hasError(part));
  const blocked = found.filter((part) => !part.released && hasError(part));
  const released = found.filter((part) => part.released);
  // Hidden bodies are usually construction geometry; take them one by one.
  const selectable = ready.filter((part) => !part.isHidden);
  // Selections survive a search, so the count never lies about what is hidden.
  const chosen = parts.filter((part) => selected.has(part.partId));
  const unsettled = chosen.filter((part) => processesOf(part).length === 0);
  const allSelected =
    selectable.length > 0 &&
    selectable.every((part) => selected.has(part.partId));
  const busy = release.isPending;

  const toggle = (partIds: string[], on: boolean) =>
    setSelected((previous) => {
      const next = new Set(previous);
      for (const id of partIds)
        if (on) next.add(id);
        else next.delete(id);
      return next;
    });

  const row = (part: PanelPart, again = false) => (
    <PartRow
      key={part.partId}
      part={part}
      processes={processes}
      processIds={processesOf(part)}
      quantity={quantityOf(part)}
      edited={!!edits[part.partId]?.processIds}
      failure={failures[part.partId]}
      selected={again ? undefined : selected.has(part.partId)}
      onSelect={(on) => toggle([part.partId], on)}
      onEdit={(change) => edit([part.partId], change)}
      onRelease={() => submit([part])}
      disabled={busy || !canRelease}
      releasing={
        busy &&
        !!release.variables?.some(({ partId }) => partId === part.partId)
      }
    />
  );

  return (
    <main className="flex h-full flex-col !p-0">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        <div ref={settings} className="space-y-2">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <ProjectPicker
                aria-label="Project"
                value={projectId}
                onChange={(id) => {
                  setChosenProject(id);
                  setProjectMissing(false);
                }}
                disabled={busy}
                invalid={projectMissing}
                describedBy={projectMissing ? `${dueId}-project` : undefined}
              />
            </div>
            <Button
              variant="ghost"
              size="icon"
              title="Refresh"
              aria-label="Refresh"
              disabled={panel.isFetching}
              onClick={() => panel.refetch()}
            >
              <RefreshCw
                className={cn("size-4", panel.isFetching && "animate-spin")}
              />
            </Button>
            <Button variant="ghost" size="icon" asChild>
              <a
                href="/kanban"
                target="_blank"
                rel="noreferrer"
                title="Open the board"
                aria-label="Open the board in a new tab"
              >
                <ExternalLink className="size-4" />
              </a>
            </Button>
          </div>
          {projectMissing && (
            <p
              id={`${dueId}-project`}
              role="alert"
              className="text-sm text-[var(--emphasis)]"
            >
              Pick a project, or Miscellaneous for one-off parts.
            </p>
          )}
          <div className="flex items-center gap-2 text-sm">
            <label htmlFor={dueId} className="shrink-0">
              Due (optional)
            </label>
            <Input
              id={dueId}
              type="date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              disabled={busy}
              className="h-8"
            />
          </div>
          {parts.length > 8 && (
            <div className="relative">
              <Search
                className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
                aria-hidden="true"
              />
              <Input
                type="search"
                aria-label="Search parts"
                placeholder="Search parts"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-8 pl-8"
              />
            </div>
          )}
        </div>

        {!canRelease && (
          <p role="status" className="bg-card rounded-md border p-3 text-sm">
            You're looking at a history entry. Open the workspace or a version
            to release parts.
          </p>
        )}
        {(release.error || panel.error) && (
          <ErrorMessage error={(release.error ?? panel.error)!} />
        )}

        {ready.length > 0 && (
          <section aria-label="Ready to release" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base">Ready to release ({ready.length})</h2>
              {selectable.length > 1 && (
                <label className="flex items-center gap-2 text-sm">
                  Select all
                  <Checkbox
                    checked={allSelected}
                    disabled={busy || !canRelease}
                    onCheckedChange={(on) =>
                      toggle(
                        selectable.map((part) => part.partId),
                        on === true
                      )
                    }
                  />
                </label>
              )}
            </div>
            <ul className="space-y-2">{ready.map((part) => row(part))}</ul>
            {scope.instanceType === "w" && (
              <p className="text-xs">
                Releasing saves an Onshape version first, so the shop builds
                exactly this design.
              </p>
            )}
          </section>
        )}

        {blocked.length > 0 && (
          <section aria-label="Fix in Onshape" className="space-y-2">
            <h2 className="text-base">Fix in Onshape ({blocked.length})</h2>
            <ul className="space-y-2">
              {blocked.map((part) => (
                <li
                  key={part.partId}
                  className="bg-card space-y-2 rounded-md border p-2.5"
                >
                  <PartHeading part={part} />
                  <ReleaseIssues
                    issues={part.issues.filter(
                      (issue) => issue.severity === "error"
                    )}
                  />
                  {!part.partNumber && scope.instanceType === "w" && (
                    <PartNumberInput partId={part.partId} queryParams={scope} />
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {released.length > 0 && (
          <Released count={released.length} open={ready.length === 0}>
            {released.map((part) =>
              part.released!.sameVersion || hasError(part) ? (
                <li
                  key={part.partId}
                  className="bg-card rounded-md border p-2.5"
                >
                  <PartHeading part={part} />
                </li>
              ) : (
                row(part, true)
              )
            )}
          </Released>
        )}

        {found.length === 0 && (
          <p className="text-sm">
            {parts.length === 0
              ? "No parts in this Part Studio."
              : "No parts match your search."}
          </p>
        )}
      </div>

      {chosen.length > 0 && (
        <div className="bg-card space-y-2 border-t p-3">
          {unsettled.length > 0 && (
            <div className="max-h-48 space-y-1.5 overflow-y-auto">
              <p className="text-sm font-semibold">
                Process for {plural(unsettled.length)} without one
              </p>
              <ProcessChips
                processes={processes}
                selectedIds={[]}
                onChange={(processIds) =>
                  edit(
                    unsettled.map((part) => part.partId),
                    { processIds }
                  )
                }
                disabled={busy}
              />
            </div>
          )}
          <Button
            className="w-full"
            disabled={busy || unsettled.length > 0}
            onClick={() => submit(chosen)}
          >
            {busy ? "Releasing…" : `Release ${plural(chosen.length)}`}
          </Button>
        </div>
      )}
    </main>
  );
}

/** Collapsed, so its thumbnails load only when someone looks. */
function Released({
  count,
  open: initiallyOpen,
  children,
}: {
  count: number;
  open: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <section aria-label="Already released" className="space-y-2">
      <h2 className="text-base">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="underline-offset-4 hover:underline"
        >
          {open ? "Hide" : "Show"} already released ({count})
        </button>
      </h2>
      {open && <ul className="space-y-2">{children}</ul>}
    </section>
  );
}

function PartHeading({ part }: { part: PanelPart }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className="flex min-w-0 flex-1 items-start gap-2.5">
      <div className="bg-muted flex size-12 shrink-0 items-center justify-center overflow-hidden rounded">
        {part.thumbnailUrl && !broken && (
          <img
            src={part.thumbnailUrl}
            alt=""
            loading="lazy"
            className="size-full object-contain"
            onError={() => setBroken(true)}
          />
        )}
      </div>
      <div className="min-w-0 flex-1 text-sm">
        <p className="truncate font-semibold" title={part.name}>
          {part.name}
        </p>
        <p className="truncate text-xs">
          {[part.partNumber, part.material].filter(Boolean).join(" · ") ||
            "No part number or material"}
        </p>
        {part.released && (
          <p className="text-xs">
            <a
              href={`/kanban?cardId=${encodeURIComponent(part.released.cardId)}`}
              target="_blank"
              rel="noreferrer"
              className="text-[var(--link)] underline"
            >
              {part.released.status}
            </a>
            {part.released.versionName && ` · ${part.released.versionName}`}
          </p>
        )}
        {part.isHidden && (
          <Badge variant="secondary" className="border-border mt-1">
            Hidden in Onshape
          </Badge>
        )}
      </div>
    </div>
  );
}

function PartRow({
  part,
  processes,
  processIds,
  quantity,
  edited,
  failure,
  selected,
  onSelect,
  onEdit,
  onRelease,
  disabled,
  releasing,
}: {
  part: PanelPart;
  processes: Process[];
  processIds: string[];
  quantity: number;
  /** The member picked the processes, so the suggestion's reason is moot. */
  edited: boolean;
  failure?: string;
  /** Undefined for a part that can't be part of a selection. */
  selected?: boolean;
  onSelect: (selected: boolean) => void;
  onEdit: (change: Edit) => void;
  onRelease: () => void;
  disabled: boolean;
  releasing: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const names = processIds.flatMap(
    (id) => processes.find((process) => process.id === id)?.name ?? []
  );
  const warnings = part.issues.filter((issue) => issue.severity === "warning");
  const label = part.partNumber ?? part.name;

  return (
    <li
      className={cn(
        "bg-card space-y-2 rounded-md border p-2.5",
        selected && "border-foreground"
      )}
    >
      <div className="flex items-start gap-2">
        <PartHeading part={part} />
        {selected !== undefined && (
          <Checkbox
            aria-label={`Select ${label}`}
            checked={selected}
            disabled={disabled}
            onCheckedChange={(on) => onSelect(on === true)}
          />
        )}
      </div>

      {picking ? (
        <div className="space-y-2">
          <ProcessChips
            processes={processes}
            selectedIds={processIds}
            onChange={(ids) => onEdit({ processIds: ids })}
            disabled={disabled}
          />
          <Button variant="outline" size="sm" onClick={() => setPicking(false)}>
            Done
          </Button>
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => setPicking(true)}
          aria-label={`Change processes for ${label}: ${names.join(", ") || "none"}`}
          className="hover:bg-muted w-full rounded border border-dashed px-2 py-1 text-left text-sm"
        >
          <span className="font-semibold">
            {names.join(" + ") || "Pick a process"}
          </span>
          {names.length > 0 && !edited && part.suggestion.reason && (
            <span className="block text-xs">{part.suggestion.reason}</span>
          )}
        </button>
      )}

      {warnings.map((issue) => (
        <p key={issue.code} className="text-xs" title={issue.fix}>
          <span className="font-semibold">Warning:</span> {issue.message}
        </p>
      ))}
      {failure && (
        <p role="alert" className="text-sm text-[var(--emphasis)]">
          {failure}
        </p>
      )}

      <div className="flex items-center gap-1.5">
        <Button
          variant="outline"
          size="icon"
          className="size-8"
          aria-label={`Make one fewer ${label}`}
          disabled={disabled || quantity <= 1}
          onClick={() => onEdit({ quantity: quantity - 1 })}
        >
          <Minus className="size-3.5" />
        </Button>
        <QuantityInput
          label={`Quantity of ${label}`}
          value={quantity}
          onChange={(value) => onEdit({ quantity: value })}
          disabled={disabled}
        />
        <Button
          variant="outline"
          size="icon"
          className="size-8"
          aria-label={`Make one more ${label}`}
          disabled={disabled}
          onClick={() => onEdit({ quantity: quantity + 1 })}
        >
          <Plus className="size-3.5" />
        </Button>
        <Button
          size="sm"
          variant={part.released ? "outline" : "default"}
          className="ml-auto"
          aria-label={`${part.released ? "Release again" : "Release"} ${label}`}
          disabled={disabled || processIds.length === 0}
          onClick={onRelease}
        >
          {releasing
            ? "Releasing…"
            : part.released
              ? "Release again"
              : "Release"}
        </Button>
      </div>
    </li>
  );
}

/** Keeps a half-typed value to itself; the panel only ever sees whole counts. */
function QuantityInput({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      type="text"
      inputMode="numeric"
      aria-label={label}
      value={draft ?? String(value)}
      disabled={disabled}
      onChange={(event) => {
        const text = event.target.value.replace(/\D/g, "");
        setDraft(text);
        if (Number(text) >= 1) onChange(Number(text));
      }}
      onBlur={() => setDraft(null)}
      className="brand-figures h-8 w-12 px-1 text-center"
    />
  );
}
