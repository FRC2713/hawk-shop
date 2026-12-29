import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ErrorDisplay, ErrorMessage } from "~/components/mfg/ErrorDisplay";
import { ProjectPicker } from "~/components/mfg/ProjectPicker";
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
import { Skeleton } from "~/components/ui/skeleton";
import { queryKeys } from "~/lib/api";
import {
  addBuyListItem,
  buyListQuery,
  removeBuyListItem,
  updateBuyListItem,
} from "~/lib/api/buyList";
import {
  BUY_LIST_STATUSES,
  type BuyListChanges,
  type BuyListItem,
  type BuyListStatus,
} from "~/lib/buyList";

const LABELS: Record<BuyListStatus, string> = {
  needed: "Needed",
  ordered: "Ordered",
  received: "Received",
};
const NEXT: Record<BuyListStatus, { status: BuyListStatus; label: string }> = {
  needed: { status: "ordered", label: "Mark ordered" },
  ordered: { status: "received", label: "Mark received" },
  received: { status: "needed", label: "Need it again" },
};

const reportError = (title: string) => (error: Error) =>
  toast.error(title, { description: <ErrorMessage error={error} /> });

function useRefresh() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.buyList.all() });
}

function ItemLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-[var(--link)] underline"
    >
      {children}
      <ExternalLink className="size-3" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

function Item({ item }: { item: BuyListItem }) {
  const refresh = useRefresh();
  const [quantity, setQuantity] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: (changes: BuyListChanges) =>
      updateBuyListItem(item.id, changes),
    onSuccess: (_saved, changes) => {
      refresh();
      if (!changes.status) return;
      // The row moves to another section, so undo doesn't use its mutation.
      toast.success(`${item.name}: ${LABELS[changes.status].toLowerCase()}`, {
        action: {
          label: "Undo",
          onClick: () =>
            updateBuyListItem(item.id, { status: item.status }).then(
              refresh,
              reportError("Couldn't undo that")
            ),
        },
      });
    },
    onError: reportError("Couldn't update the item"),
    onSettled: () => setQuantity(null),
  });
  const remove = useMutation({
    mutationFn: () => removeBuyListItem(item.id),
    onSuccess: () => {
      refresh();
      toast.success(`Removed ${item.name}`);
    },
    onError: reportError("Couldn't remove the item"),
  });
  const saveQuantity = () => {
    const next = Number(quantity);
    if (quantity === null) return;
    if (Number.isInteger(next) && next > 0 && next !== item.quantity)
      update.mutate({ quantity: next });
    else setQuantity(null);
  };
  const next = NEXT[item.status];
  return (
    <li className="bg-card flex flex-wrap items-start gap-x-4 gap-y-2 rounded-lg border px-4 py-3">
      {item.status === "needed" ? (
        <Input
          type="number"
          min={1}
          inputMode="numeric"
          aria-label={`Quantity of ${item.name}`}
          value={quantity ?? item.quantity}
          disabled={update.isPending}
          onChange={(event) => setQuantity(event.target.value)}
          onBlur={saveQuantity}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") setQuantity(null);
          }}
          className="brand-figures h-11 w-20 text-right sm:h-9"
        />
      ) : (
        <span className="brand-figures w-20 pt-1.5 pr-3 text-right">
          {item.quantity}
        </span>
      )}
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-heading font-semibold break-words">{item.name}</p>
        <p className="text-muted-foreground flex flex-wrap gap-x-3 text-sm break-words">
          {item.part_number && <span>{item.part_number}</span>}
          {item.vendor && <span>{item.vendor}</span>}
          <span>{item.project.name}</span>
          {item.added_by && <span>Added by {item.added_by}</span>}
        </p>
        {item.notes && (
          <p className="mt-1 text-sm break-words whitespace-pre-line">
            {item.notes}
          </p>
        )}
        {(item.product_url || item.hawk_cad_url) && (
          <p className="mt-1 flex flex-wrap gap-x-4 text-sm">
            {item.product_url && (
              <ItemLink href={item.product_url}>Product page</ItemLink>
            )}
            {item.hawk_cad_url && (
              <ItemLink href={item.hawk_cad_url}>Hawk CAD</ItemLink>
            )}
          </p>
        )}
      </div>
      <div className="flex gap-1 max-sm:w-full">
        <Button
          variant={item.status === "received" ? "ghost" : "outline"}
          className="h-11 max-sm:flex-1 sm:h-9"
          disabled={update.isPending}
          aria-label={`${next.label}: ${item.name}`}
          onClick={() => update.mutate({ status: next.status })}
        >
          {next.label}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-11 sm:size-9"
          disabled={remove.isPending}
          aria-label={`Remove ${item.name}`}
          title="Remove from the buy list"
          onClick={() => {
            if (window.confirm(`Remove ${item.name} from the buy list?`))
              remove.mutate();
          }}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
    </li>
  );
}

const EMPTY = {
  name: "",
  quantity: "1",
  part_number: "",
  vendor: "",
  product_url: "",
};

function AddItem({ projectId }: { projectId: string | null }) {
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState(EMPTY);
  const [project, setProject] = useState(projectId);
  const add = useMutation({
    mutationFn: addBuyListItem,
    onSuccess: (item) => {
      refresh();
      // The next item is usually for the same project.
      setFields(EMPTY);
      toast.success(`Added ${item.name}`);
    },
  });
  const field = (
    name: keyof typeof EMPTY,
    label: string,
    props: React.ComponentProps<typeof Input> = {}
  ) => (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={`buy-${name}`}>{label}</Label>
      <Input
        id={`buy-${name}`}
        value={fields[name]}
        onChange={(event) =>
          setFields({ ...fields, [name]: event.target.value })
        }
        className="h-11 sm:h-9"
        {...props}
      />
    </div>
  );
  if (!open)
    return (
      <Button
        className="h-11 sm:h-9"
        onClick={() => {
          setProject(projectId);
          setOpen(true);
        }}
      >
        <Plus className="size-4" />
        Add item
      </Button>
    );
  return (
    <form
      aria-label="Add an item"
      className="bg-card flex w-full flex-col gap-4 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate({
          project_id: project ?? "",
          name: fields.name,
          quantity: Number(fields.quantity),
          part_number: fields.part_number,
          vendor: fields.vendor,
          product_url: fields.product_url,
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {field("name", "Name", { required: true, autoFocus: true })}
        {field("quantity", "Quantity", {
          type: "number",
          min: 1,
          required: true,
          inputMode: "numeric",
        })}
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="buy-project">Project</Label>
          <ProjectPicker
            id="buy-project"
            value={project}
            onChange={setProject}
          />
        </div>
        {field("vendor", "Vendor")}
        {field("part_number", "Part number")}
        {field("product_url", "Product link", {
          type: "url",
          placeholder: "https://",
        })}
      </div>
      {add.error && (
        <p role="alert" className="text-destructive text-sm">
          {add.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" className="h-11 sm:h-9" disabled={add.isPending}>
          Add to buy list
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11 sm:h-9"
          onClick={() => {
            add.reset();
            setOpen(false);
          }}
        >
          Close
        </Button>
      </div>
    </form>
  );
}

/** Parts the team buys, by project, from needed through ordered to received. */
export function BuyListClient() {
  const { data: items = [], isLoading, error } = useQuery(buyListQuery());
  const [projectId, setProjectId] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("project")
  );
  const choices = [
    ...new Map(items.map((item) => [item.project.id, item.project])).values(),
  ];
  const shown = items.filter(
    (item) => !projectId || item.project.id === projectId
  );
  const choose = (value: string) => {
    const id = value === "all" ? null : value;
    setProjectId(id);
    // Keep the address shareable, as the board does.
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("project", id);
    else url.searchParams.delete("project");
    window.history.replaceState(null, "", url);
  };
  return (
    <main className="bg-background flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-5 py-4 sm:py-6">
        <header className="flex flex-col gap-1">
          <h1 className="text-2xl font-bold tracking-tight">Buy list</h1>
          <p className="text-muted-foreground text-sm text-pretty">
            Parts to buy for each project. Mark them ordered, then received.
          </p>
        </header>
        <div className="flex flex-wrap items-start gap-3">
          <Select value={projectId ?? "all"} onValueChange={choose}>
            <SelectTrigger
              aria-label="Filter by project"
              className="bg-card h-11 w-56 max-w-full sm:h-9"
            >
              <SelectValue placeholder="All projects" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All projects</SelectItem>
              {choices.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <AddItem projectId={projectId} />
        </div>
        {error ? (
          <ErrorDisplay error={error} />
        ) : isLoading ? (
          <div className="flex flex-col gap-2">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {projectId
              ? "Nothing on the buy list for this project."
              : "Nothing on the buy list yet."}
          </p>
        ) : (
          BUY_LIST_STATUSES.map((status) => {
            const rows = shown.filter((item) => item.status === status);
            return (
              rows.length > 0 && (
                <section
                  key={status}
                  aria-labelledby={`buy-${status}`}
                  className="space-y-3"
                >
                  <h2
                    id={`buy-${status}`}
                    className="font-heading text-muted-foreground text-sm font-semibold tracking-wide uppercase"
                  >
                    {LABELS[status]} ·{" "}
                    <span className="brand-figures">{rows.length}</span>
                  </h2>
                  <ul className="flex flex-col gap-2">
                    {rows.map((item) => (
                      <Item key={item.id} item={item} />
                    ))}
                  </ul>
                </section>
              )
            );
          })
        )}
      </div>
    </main>
  );
}
