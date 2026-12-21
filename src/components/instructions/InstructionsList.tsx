import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { BookOpen, FileText, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { ErrorDisplay, ErrorMessage } from "~/components/mfg/ErrorDisplay";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
  instructionSetsQuery,
  instructionTemplateQuery,
  projectsQuery,
  queryKeys,
  sortProjectsForDisplay,
  updateInstructionTemplate,
  type InstructionSetSummary,
} from "~/lib/api";
import { StatusBadge, WriterMissingNotice, plural } from "./common";

const ALL_PROJECTS = "__all";

function SetRow({ set }: { set: InstructionSetSummary }) {
  return (
    <li>
      <a
        href={`/instructions/${encodeURIComponent(set.id)}`}
        className="bg-card hover:border-primary focus-visible:border-primary text-foreground flex flex-wrap items-start gap-3 rounded-lg border px-4 py-3 no-underline"
      >
        <BookOpen
          className="mt-0.5 size-5 shrink-0 text-[var(--hawk-teal)]"
          aria-hidden="true"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-heading truncate font-semibold">
            {set.title}
          </span>
          <span className="text-muted-foreground text-sm">
            {set.assembly_name}
            {set.version_name && ` · ${set.version_name}`}
            {set.project_name && ` · ${set.project_name}`}
          </span>
          <span className="text-muted-foreground text-xs">
            {plural(set.part_count, "part")} · Made by{" "}
            {set.created_by_name ?? "a member"} on{" "}
            {format(parseISO(set.created_at), "MMM d, yyyy")}
          </span>
        </span>
        <StatusBadge status={set.status} />
      </a>
    </li>
  );
}

function TemplateDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { data: template, error } = useQuery({
    ...instructionTemplateQuery(),
    enabled: open,
  });
  const [draft, setDraft] = useState<{ before: string; step: string } | null>(
    null
  );
  const before = draft?.before ?? template?.before_you_start ?? "";
  const step = draft?.step ?? template?.step_additions ?? "";
  const save = useMutation({
    mutationFn: () =>
      updateInstructionTemplate({
        before_you_start: before,
        step_additions: step,
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKeys.instructions.template(), saved);
      setDraft(null);
      onOpenChange(false);
      toast.success("Template saved. New instructions will start with it.");
    },
    onError: (failure) =>
      toast.error("Couldn't save the template", {
        description: <ErrorMessage error={failure} />,
      }),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setDraft(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Team template</DialogTitle>
          <DialogDescription>
            New sets of instructions start with this text. Each set can then be
            edited on its own; changing the template doesn't change existing
            sets.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <ErrorDisplay error={error} />
        ) : (
          <form
            id="instruction-template"
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate();
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="template-before">Before you start</Label>
              <Textarea
                id="template-before"
                rows={7}
                value={before}
                maxLength={8000}
                placeholder={
                  "Tools: hex keys, …\nSafety: safety glasses on in the shop.\nPrep: …"
                }
                onChange={(event) =>
                  setDraft({ before: event.target.value, step })
                }
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="template-step">
                Changes and additions (each step)
              </Label>
              <Textarea
                id="template-step"
                rows={3}
                value={step}
                maxLength={4000}
                placeholder="Leave empty, or add prompts such as “Changes since this version:”"
                onChange={(event) =>
                  setDraft({ before, step: event.target.value })
                }
              />
            </div>
          </form>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="instruction-template"
            disabled={save.isPending || !template}
          >
            Save template
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Every set of build instructions, newest first, with search and a project filter. */
export function InstructionsList() {
  const { data, isLoading, error } = useQuery(instructionSetsQuery());
  const { data: projects = [] } = useQuery(projectsQuery());
  const [search, setSearch] = useState("");
  const [project, setProject] = useState(ALL_PROJECTS);
  const [templateOpen, setTemplateOpen] = useState(false);

  const sets = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return (data?.sets ?? []).filter((set) => {
      if (project !== ALL_PROJECTS && set.project_id !== project) return false;
      const haystack = [
        set.title,
        set.assembly_name,
        set.version_name,
        set.project_name,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
  }, [data, search, project]);

  const usedProjects = sortProjectsForDisplay(
    projects.filter((item) =>
      data?.sets.some((set) => set.project_id === item.id)
    )
  );

  return (
    <main className="bg-background flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-bold tracking-tight">
              Build instructions
            </h1>
            <p className="text-muted-foreground text-sm">
              Step-by-step instructions made from an Onshape assembly version,
              with an exploded view and pictures of every part.
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setTemplateOpen(true)}>
              <FileText className="size-4" aria-hidden="true" />
              Team template
            </Button>
            <Button asChild>
              <a href="/instructions/new">
                <Plus className="size-4" aria-hidden="true" />
                New instructions
              </a>
            </Button>
          </div>
        </header>
        {data && !data.writer_available && <WriterMissingNotice />}
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-56 flex-1">
            <Search
              className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
              aria-hidden="true"
            />
            <Input
              aria-label="Search instructions"
              placeholder="Search by title, assembly or project"
              className="pl-8"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <Select value={project} onValueChange={setProject}>
            <SelectTrigger className="w-56" aria-label="Filter by project">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
              {usedProjects.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {error ? (
          <ErrorDisplay error={error} />
        ) : isLoading ? (
          <div className="flex flex-col gap-2">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-20 w-full" />
            ))}
          </div>
        ) : !data?.sets.length ? (
          <section className="bg-card flex flex-col items-start gap-3 rounded-lg border p-6">
            <h2 className="font-heading font-semibold">No instructions yet</h2>
            <p className="text-muted-foreground text-sm">
              Paste a link to a released version of an Onshape assembly to make
              the first set.
            </p>
            <Button asChild>
              <a href="/instructions/new">
                <Plus className="size-4" aria-hidden="true" />
                New instructions
              </a>
            </Button>
          </section>
        ) : sets.length ? (
          <ul className="flex flex-col gap-2" aria-label="Instructions">
            {sets.map((set) => (
              <SetRow key={set.id} set={set} />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">
            No instructions match.
          </p>
        )}
      </div>
      <TemplateDialog open={templateOpen} onOpenChange={setTemplateOpen} />
    </main>
  );
}
