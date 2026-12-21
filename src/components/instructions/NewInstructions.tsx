import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, Sparkles } from "lucide-react";
import { ErrorDisplay } from "~/components/mfg/ErrorDisplay";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import {
  createInstructionSet,
  projectsQuery,
  queryKeys,
  sortProjectsForPicker,
} from "~/lib/api";
import { parseAssemblyLink } from "~/lib/instructions/shared";

const NO_PROJECT = "__none";

/** Make a set from an Onshape assembly link, then open it. */
export function NewInstructions() {
  const queryClient = useQueryClient();
  const { data: projects = [] } = useQuery(projectsQuery());
  const [link, setLink] = useState("");
  const [title, setTitle] = useState("");
  const [project, setProject] = useState(NO_PROJECT);
  const [touched, setTouched] = useState(false);
  const parsed = link.trim() ? parseAssemblyLink(link) : null;
  const linkError = touched && parsed && !parsed.ok ? parsed.error : null;

  const create = useMutation({
    mutationFn: () =>
      createInstructionSet({
        link,
        title: title.trim() || undefined,
        project_id: project === NO_PROJECT ? null : project,
      }),
    onSuccess: (set) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.instructions.all() });
      window.location.href = `/instructions/${encodeURIComponent(set.id)}`;
    },
  });

  return (
    <main className="bg-background flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-2xl flex-col gap-6">
        <a href="/instructions" className="text-sm font-semibold">
          <ArrowLeft className="mr-1 inline size-4" aria-hidden="true" />
          All instructions
        </a>
        <header className="flex flex-col gap-1">
          <h1 className="text-2xl font-bold tracking-tight">
            New instructions
          </h1>
          <p className="text-muted-foreground text-sm">
            Hawk Shop reads the assembly from Onshape, exports its 3D model,
            takes pictures of each step and part, and has Claude write the
            steps. This takes a few minutes the first time.
          </p>
        </header>
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (parsed?.ok) create.mutate();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="assembly-link">Onshape assembly link</Label>
            <Input
              id="assembly-link"
              required
              autoFocus
              inputMode="url"
              placeholder="https://cad.onshape.com/documents/…/v/…/e/…"
              value={link}
              aria-invalid={Boolean(linkError)}
              aria-describedby="assembly-link-help"
              onChange={(event) => setLink(event.target.value)}
              onBlur={() => setTouched(true)}
            />
            <p
              id="assembly-link-help"
              className={
                linkError
                  ? "text-destructive text-sm"
                  : "text-muted-foreground text-sm"
              }
              role={linkError ? "alert" : undefined}
            >
              {linkError ??
                "Open the assembly tab in a released version (Versions and history), then copy the address bar. Instructions are always made from a version, so they never change under you."}
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="instructions-title">Title (optional)</Label>
            <Input
              id="instructions-title"
              maxLength={100}
              placeholder="Defaults to the assembly's name"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="instructions-project">Project (optional)</Label>
            <Select value={project} onValueChange={setProject}>
              <SelectTrigger id="instructions-project" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PROJECT}>No project</SelectItem>
                {sortProjectsForPicker(projects).map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {create.error && <ErrorDisplay error={create.error} />}
          <div>
            <Button type="submit" disabled={create.isPending || !link.trim()}>
              {create.isPending ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="size-4" aria-hidden="true" />
              )}
              {create.isPending ? "Reading the assembly…" : "Make instructions"}
            </Button>
          </div>
        </form>
      </div>
    </main>
  );
}
