import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  ExternalLink,
  Lightbulb,
  Loader2,
  Package,
  Pencil,
  Printer,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { ErrorDisplay, ErrorMessage } from "~/components/mfg/ErrorDisplay";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Textarea } from "~/components/ui/textarea";
import {
  deleteInstructionSet,
  finishInstructionCapture,
  instructionSetQuery,
  projectsQuery,
  queryKeys,
  regenerateInstructionSet,
  sortProjectsForPicker,
  updateInstructionSet,
  updateStepAdditions,
  uploadInstructionImage,
  type InstructionPart,
  type InstructionSetDetail,
  type InstructionStep,
} from "~/lib/api";
import { assemblyUrl } from "~/lib/instructions/shared";
import type { ExplodedViewerHandle } from "./ExplodedViewer";

// three.js is most of this page's script; load it after the text is on screen.
const ExplodedViewer = lazy(() =>
  import("./ExplodedViewer").then((module) => ({
    default: module.ExplodedViewer,
  }))
);
import { StatusBadge, WriterMissingNotice, plural } from "./common";

const NO_PROJECT = "__none";

const MATE_WORDS: Record<string, string> = {
  FASTENED: "Fastened",
  REVOLUTE: "Rotates",
  SLIDER: "Slides",
  CYLINDRICAL: "Rotates and slides",
  PLANAR: "Planar",
  BALL: "Ball joint",
  PIN_SLOT: "Pin in slot",
  PARALLEL: "Parallel",
};

function useSetMutation<T>(
  id: string,
  run: (value: T) => Promise<unknown>,
  failure: string,
  onDone?: () => void
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (result) => {
      if (result && typeof result === "object" && "steps" in result)
        queryClient.setQueryData(
          queryKeys.instructions.detail(id),
          result as InstructionSetDetail
        );
      else
        queryClient.invalidateQueries({
          queryKey: queryKeys.instructions.detail(id),
        });
      queryClient.invalidateQueries({
        queryKey: queryKeys.instructions.all(),
        exact: true,
      });
      onDone?.();
    },
    onError: (error) =>
      toast.error(failure, { description: <ErrorMessage error={error} /> }),
  });
}

/** Text a member owns: shown as written, edited in place. */
function EditableText({
  label,
  value,
  emptyText,
  maxLength,
  rows,
  onSave,
  saving,
}: {
  label: string;
  value: string;
  emptyText: string;
  maxLength: number;
  rows: number;
  onSave: (text: string) => void;
  saving: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null)
    return (
      <div className="flex flex-col gap-2">
        {value ? (
          <p className="whitespace-pre-wrap">{value}</p>
        ) : (
          <p className="text-muted-foreground text-sm print:hidden">
            {emptyText}
          </p>
        )}
        <div className="print:hidden">
          <Button size="sm" variant="ghost" onClick={() => setDraft(value)}>
            <Pencil className="size-4" aria-hidden="true" />
            Edit {label.toLowerCase()}
          </Button>
        </div>
      </div>
    );
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(draft);
        setDraft(null);
      }}
    >
      <Textarea
        aria-label={label}
        autoFocus
        rows={rows}
        maxLength={maxLength}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          Save
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setDraft(null)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function PartTile({ part }: { part: InstructionPart }) {
  return (
    <li className="bg-card flex break-inside-avoid items-center gap-3 rounded-lg border p-2">
      {part.image_url ? (
        <img
          src={part.image_url}
          alt=""
          className="bg-muted size-16 shrink-0 rounded object-contain"
          loading="lazy"
        />
      ) : (
        <span className="bg-muted flex size-16 shrink-0 items-center justify-center rounded">
          <Package
            className="text-muted-foreground size-6"
            aria-hidden="true"
          />
        </span>
      )}
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold">
          <span className="brand-figures">{part.quantity}×</span> {part.name}
        </span>
        {part.part_number && (
          <span className="text-muted-foreground brand-figures text-xs">
            {part.part_number}
          </span>
        )}
      </span>
    </li>
  );
}

function StepCard({
  set,
  step,
  number,
}: {
  set: InstructionSetDetail;
  step: InstructionStep;
  number: number;
}) {
  const save = useSetMutation(
    set.id,
    (additions: string) =>
      updateStepAdditions(set.id, step.step_key, additions),
    "Couldn't save the step"
  );
  const final = number === set.steps.length;
  const { parts, subassemblies, mates } = step.contents;
  return (
    <li className="bg-card flex break-inside-avoid flex-col gap-4 rounded-xl border p-4 sm:p-5">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="brand-figures text-primary text-lg font-bold">
          Step {number}
        </span>
        <h3 className="text-lg font-semibold">
          {step.title ||
            (final ? `Final assembly: ${step.name}` : `Build ${step.name}`)}
        </h3>
        {step.quantity > 1 && (
          <Badge variant="secondary">Build {step.quantity}</Badge>
        )}
      </header>
      <div className="grid gap-4 md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]">
        <div className="flex flex-col gap-4">
          {step.instructions?.length ? (
            <ol className="list-decimal space-y-1.5 pl-5">
              {step.instructions.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ol>
          ) : (
            set.writer_available && (
              <p className="text-muted-foreground text-sm">
                No written steps yet.
              </p>
            )
          )}
          {step.warnings?.length ? (
            <div className="bg-muted border-primary border-l-4 px-3.5 py-3">
              <p className="font-heading flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="size-4" aria-hidden="true" />
                Caution
              </p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                {step.warnings.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {step.tips?.length ? (
            <div className="bg-muted border-l-4 border-[var(--hawk-teal)] px-3.5 py-3">
              <p className="font-heading flex items-center gap-1.5 font-semibold">
                <Lightbulb className="size-4" aria-hidden="true" />
                Tips
              </p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                {step.tips.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <div className="flex flex-col gap-3">
          {step.image_url && (
            <img
              src={step.image_url}
              alt={`Exploded view of ${step.name}`}
              className="bg-muted w-full rounded-lg border object-contain"
              loading="lazy"
            />
          )}
          <div className="text-sm">
            <p className="font-heading font-semibold">You need</p>
            <ul className="mt-1 space-y-0.5">
              {subassemblies.map((sub) => (
                <li key={sub.stepKey}>
                  <span className="brand-figures">{sub.quantity}×</span>{" "}
                  {sub.name}{" "}
                  <span className="text-muted-foreground">
                    (from step{" "}
                    {set.steps.findIndex(
                      (item) => item.step_key === sub.stepKey
                    ) + 1}
                    )
                  </span>
                </li>
              ))}
              {parts.map((part) => (
                <li key={part.key}>
                  <span className="brand-figures">{part.quantity}×</span>{" "}
                  {part.name}
                  {part.standard && (
                    <span className="text-muted-foreground"> (hardware)</span>
                  )}
                </li>
              ))}
            </ul>
            {mates.length > 0 && (
              <details className="mt-2 print:hidden">
                <summary className="cursor-pointer font-semibold">
                  Joints in the CAD ({mates.length})
                </summary>
                <ul className="mt-1 space-y-0.5">
                  {mates.map((mate, index) => (
                    <li key={index}>
                      {MATE_WORDS[mate.type] ?? mate.type}
                      {mate.between.length
                        ? `: ${mate.between.join(" to ")}`
                        : ""}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
      </div>
      <section className="border-t pt-3">
        <h4 className="font-heading text-sm font-semibold">
          Changes and additions
        </h4>
        <EditableText
          label="Changes and additions"
          value={step.additions}
          emptyText="Add notes for this step, such as changes made since this version."
          maxLength={4000}
          rows={4}
          saving={save.isPending}
          onSave={(text) => save.mutate(text)}
        />
      </section>
    </li>
  );
}

type CaptureProgress = { done: number; total: number } | null;

/**
 * Take every picture from the 3D model and upload it: the overview, one per
 * step and one per part. Pictures whose nodes can't be found in the model
 * are skipped; the step or part shows without one.
 */
async function capturePictures(
  set: InstructionSetDetail,
  viewer: ExplodedViewerHandle,
  onProgress: (progress: CaptureProgress) => void
) {
  const jobs: Array<{
    kind: "overview" | "step" | "part";
    key: string;
    take: () => Promise<Blob | null>;
  }> = [
    {
      kind: "overview",
      key: "overview",
      take: () => viewer.capture({ mode: "overview" }),
    },
    ...set.steps.map((step) => ({
      kind: "step" as const,
      key: step.step_key,
      take: () => viewer.capture({ mode: "step", nodeNames: step.node_names }),
    })),
    ...set.parts.map((part) => ({
      kind: "part" as const,
      key: part.part_key,
      take: () => viewer.capture({ mode: "part", nodeNames: part.node_names }),
    })),
  ];
  onProgress({ done: 0, total: jobs.length });
  for (const [index, job] of jobs.entries()) {
    const png = await job.take();
    if (png) await uploadInstructionImage(set.id, job.kind, job.key, png);
    onProgress({ done: index + 1, total: jobs.length });
  }
}

function StatusPanel({
  set,
  progress,
  onRetry,
  retrying,
}: {
  set: InstructionSetDetail;
  progress: CaptureProgress;
  onRetry: () => void;
  retrying: boolean;
}) {
  if (set.status === "ready") return null;
  const panel =
    "bg-muted flex flex-col gap-2 border-l-4 px-3.5 py-3 print:hidden";
  if (set.status === "failed")
    return (
      <section className={`${panel} border-primary`} role="alert">
        <p className="font-heading font-semibold">Something went wrong</p>
        <p className="text-sm">
          {set.status_detail ?? "This set couldn't be finished."}
        </p>
        <div>
          <Button size="sm" onClick={onRetry} disabled={retrying}>
            <RefreshCw className="size-4" aria-hidden="true" />
            Try again
          </Button>
        </div>
      </section>
    );
  const message =
    set.status === "exporting"
      ? "Exporting the 3D model from Onshape. This usually takes under a minute, and only happens once per version."
      : set.status === "capturing"
        ? progress
          ? `Taking pictures: ${progress.done} of ${progress.total}. Keep this page open.`
          : "Loading the model to take pictures. Keep this page open."
        : "Claude is writing the steps. This can take a minute or two; you can leave this page.";
  return (
    <section
      className={`${panel} border-[var(--hawk-teal)]`}
      aria-live="polite"
    >
      <p className="flex items-center gap-2 text-sm">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        {message}
      </p>
      {progress && set.status === "capturing" && (
        <progress
          className="accent-primary h-2 w-full"
          value={progress.done}
          max={progress.total}
        />
      )}
    </section>
  );
}

function DetailsDialog({
  set,
  open,
  onOpenChange,
}: {
  set: InstructionSetDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: projects = [] } = useQuery(projectsQuery());
  const [title, setTitle] = useState(set.title);
  const [project, setProject] = useState(set.project_id ?? NO_PROJECT);
  const save = useSetMutation(
    set.id,
    () =>
      updateInstructionSet(set.id, {
        title,
        project_id: project === NO_PROJECT ? null : project,
      }),
    "Couldn't save",
    () => onOpenChange(false)
  );
  const choices = sortProjectsForPicker(projects);
  const current = projects.find((item) => item.id === set.project_id);
  if (current && !choices.includes(current)) choices.unshift(current);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit details</DialogTitle>
        </DialogHeader>
        <form
          id="instruction-details"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(undefined);
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="details-title">Title</Label>
            <Input
              id="details-title"
              required
              maxLength={100}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="details-project">Project</Label>
            <Select value={project} onValueChange={setProject}>
              <SelectTrigger id="details-project" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PROJECT}>No project</SelectItem>
                {choices.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="instruction-details"
            disabled={save.isPending || !title.trim()}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One set of build instructions. */
export function InstructionSetView({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const { data: set, error, isLoading } = useQuery(instructionSetQuery(id));
  const viewer = useRef<ExplodedViewerHandle>(null);
  const [viewerReady, setViewerReady] = useState(false);
  const [progress, setProgress] = useState<CaptureProgress>(null);
  const capturing = useRef(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const regenerate = useSetMutation(
    id,
    (options: { pictures?: boolean }) => regenerateInstructionSet(id, options),
    "Couldn't start over"
  );
  const saveBefore = useSetMutation(
    id,
    (text: string) => updateInstructionSet(id, { before_you_start: text }),
    "Couldn't save"
  );
  const remove = useMutation({
    mutationFn: () => deleteInstructionSet(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.instructions.all() });
      window.location.href = "/instructions";
    },
    onError: (failure) =>
      toast.error("Couldn't delete", {
        description: <ErrorMessage error={failure} />,
      }),
  });

  // Take the pictures as soon as the server is waiting for them and the
  // model is on screen. One run per page; a second tab only repeats uploads.
  useEffect(() => {
    if (!set || set.status !== "capturing" || !viewerReady || !viewer.current)
      return;
    if (capturing.current) return;
    capturing.current = true;
    capturePictures(set, viewer.current, setProgress)
      .then(() => finishInstructionCapture(id))
      .then((next) =>
        queryClient.setQueryData(queryKeys.instructions.detail(id), next)
      )
      .catch((failure) => {
        toast.error("Couldn't take the pictures", {
          description: <ErrorMessage error={failure} />,
        });
        queryClient.invalidateQueries({
          queryKey: queryKeys.instructions.detail(id),
        });
      })
      .finally(() => {
        capturing.current = false;
        setProgress(null);
      });
  }, [set, viewerReady, id, queryClient]);

  if (error)
    return (
      <main className="bg-background flex-1 p-6">
        <ErrorDisplay error={error} />
      </main>
    );
  if (isLoading || !set)
    return (
      <main className="bg-background flex-1 p-6">
        <div className="mx-auto flex max-w-5xl flex-col gap-4">
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-[420px] w-full" />
        </div>
      </main>
    );

  const working = set.status === "exporting" || set.status === "writing";
  const hardware = set.parts.filter((part) => part.standard);
  const madeParts = set.parts.filter((part) => !part.standard);
  const ref = {
    documentId: set.document_id,
    versionId: set.version_id,
    elementId: set.element_id,
  };

  return (
    <main className="bg-background flex-1 overflow-y-auto">
      <article className="mx-auto flex max-w-5xl flex-col gap-6 print:max-w-none">
        <a href="/instructions" className="text-sm font-semibold print:hidden">
          <ArrowLeft className="mr-1 inline size-4" aria-hidden="true" />
          All instructions
        </a>
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
              {set.title}
            </h1>
            <p className="text-muted-foreground text-sm">
              {set.assembly_name}
              {set.version_name && ` · Version ${set.version_name}`}
              {set.project_name && ` · ${set.project_name}`}
              {" · "}
              {plural(set.part_count, "part")}
            </p>
            <p className="text-muted-foreground text-xs">
              Made by {set.created_by_name ?? "a member"} on{" "}
              {format(parseISO(set.created_at), "MMM d, yyyy")}
              {set.written_at &&
                ` · Steps written by Claude on ${format(parseISO(set.written_at), "MMM d, yyyy")}`}
            </p>
            <a
              href={assemblyUrl(ref)}
              target="_blank"
              rel="noreferrer"
              className="text-sm font-semibold print:hidden"
            >
              Open in Onshape
              <ExternalLink
                className="ml-1 inline size-3.5"
                aria-hidden="true"
              />
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <StatusBadge status={set.status} />
            <Button size="sm" variant="outline" onClick={() => window.print()}>
              <Printer className="size-4" aria-hidden="true" />
              Print
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setDetailsOpen(true)}
            >
              <Pencil className="size-4" aria-hidden="true" />
              Edit details
            </Button>
            {set.writer_available && (
              <Button
                size="sm"
                variant="outline"
                disabled={
                  working || set.status === "capturing" || regenerate.isPending
                }
                onClick={() => regenerate.mutate({})}
              >
                <Sparkles className="size-4" aria-hidden="true" />
                Rewrite steps
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={
                working ||
                set.status === "capturing" ||
                !set.model_url ||
                regenerate.isPending
              }
              onClick={() => regenerate.mutate({ pictures: true })}
            >
              <Camera className="size-4" aria-hidden="true" />
              Retake pictures
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={working}
              onClick={() => setConfirmDelete(true)}
              aria-label="Delete these instructions"
            >
              <Trash2 className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </header>

        <StatusPanel
          set={set}
          progress={progress}
          retrying={regenerate.isPending}
          onRetry={() => regenerate.mutate({})}
        />
        {!set.writer_available && (
          <div className="print:hidden">
            <WriterMissingNotice />
          </div>
        )}

        {set.model_url && (
          <section
            aria-labelledby="exploded-view"
            className="flex flex-col gap-2 print:hidden"
          >
            <h2
              id="exploded-view"
              className="font-heading text-lg font-semibold"
            >
              Exploded view
            </h2>
            <Suspense
              fallback={
                <Skeleton className="h-[320px] w-full rounded-lg sm:h-[520px]" />
              }
            >
              <ExplodedViewer
                ref={viewer}
                modelUrl={set.model_url}
                explode={set.explode}
                onReady={() => setViewerReady(true)}
              />
            </Suspense>
          </section>
        )}
        {set.overview_image_url && (
          <img
            src={set.overview_image_url}
            alt={`Exploded view of ${set.assembly_name}`}
            className="hidden w-full print:block"
          />
        )}

        {set.summary && (
          <section aria-labelledby="summary" className="flex flex-col gap-1">
            <h2 id="summary" className="font-heading text-lg font-semibold">
              Overview
            </h2>
            <p>{set.summary}</p>
          </section>
        )}

        <section
          aria-labelledby="before-you-start"
          className="flex flex-col gap-2"
        >
          <h2
            id="before-you-start"
            className="font-heading text-lg font-semibold"
          >
            Before you start
          </h2>
          <EditableText
            label="Before you start"
            value={set.before_you_start}
            emptyText="Add tools, safety rules and preparation. New sets start with the team template."
            maxLength={8000}
            rows={8}
            saving={saveBefore.isPending}
            onSave={(text) => saveBefore.mutate(text)}
          />
        </section>

        <section aria-labelledby="parts" className="flex flex-col gap-3">
          <h2 id="parts" className="font-heading text-lg font-semibold">
            Parts
          </h2>
          {madeParts.length > 0 && (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {madeParts.map((part) => (
                <PartTile key={part.part_key} part={part} />
              ))}
            </ul>
          )}
          {hardware.length > 0 && (
            <>
              <h3 className="font-heading font-semibold">Hardware</h3>
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {hardware.map((part) => (
                  <PartTile key={part.part_key} part={part} />
                ))}
              </ul>
            </>
          )}
        </section>

        <section aria-labelledby="steps" className="flex flex-col gap-3">
          <h2 id="steps" className="font-heading text-lg font-semibold">
            Steps
          </h2>
          <ol className="flex flex-col gap-4">
            {set.steps.map((step, index) => (
              <StepCard
                key={step.step_key}
                set={set}
                step={step}
                number={index + 1}
              />
            ))}
          </ol>
        </section>
      </article>

      <DetailsDialog
        key={`${set.title}|${set.project_id}`}
        set={set}
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
      />
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{set.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the steps, pictures and everyone's notes for this
              set. The assembly in Onshape isn't changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
