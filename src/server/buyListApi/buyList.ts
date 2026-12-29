import "virtual:hawk-shop/server-only";

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  BUY_LIST_STATUSES,
  type BuyListChanges,
  type BuyListItem,
  type BuyListStatus,
  type NewBuyListItem,
} from "~/lib/buyList";
import type { SessionActor } from "~/lib/sessionActor";
import { db } from "~/server/db/client";
import { buyListItems, projects, users } from "~/server/db/schema";
import { publishKanbanEvent } from "~/server/events/bus";

/** A rejected buy list change, with the HTTP status the route should answer. */
export class BuyListError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
  }
}

const optionalText = (label: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `${label} can be at most ${max} characters`)
    .transform((value) => value || null)
    .nullable()
    .optional();

/** Links are shown to every member, so only web pages are allowed. */
const link = (label: string) =>
  z
    .string()
    .trim()
    .max(2048, `${label} is too long`)
    .refine((value) => {
      if (!value) return true;
      try {
        const url = new URL(value);
        return url.protocol === "https:" || url.protocol === "http:";
      } catch {
        return false;
      }
    }, `${label} must be a web address`)
    .transform((value) => value || null)
    .nullable()
    .optional();

/** The fields a member or an app can set. */
export const buyListFields = {
  project_id: z.string({ error: "Pick a project" }).min(1, "Pick a project"),
  name: z
    .string({ error: "Name is required" })
    .trim()
    .min(1, "Name is required")
    .max(200, "Name can be at most 200 characters"),
  quantity: z
    .number({ error: "Quantity must be a number" })
    .int("Quantity must be a whole number")
    .min(1, "Quantity must be at least 1")
    .max(100_000, "Quantity is too large"),
  part_number: optionalText("Part number", 100),
  vendor: optionalText("Vendor", 100),
  product_url: link("Product link"),
  hawk_cad_url: link("Hawk CAD link"),
  notes: optionalText("Notes", 1000),
};
const newItem = z.object(buyListFields);
const changes = newItem
  .partial()
  .extend({ status: z.enum(BUY_LIST_STATUSES).optional() });

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new BuyListError(
    [...new Set(parsed.error.issues.map((issue) => issue.message))].join(". "),
    400
  );
}

function requireProject(id: string) {
  const project = db
    .select({ id: projects.id, archived_at: projects.archived_at })
    .from(projects)
    .where(eq(projects.id, id))
    .get();
  if (!project)
    throw new BuyListError("That project no longer exists. Pick another.", 400);
  if (project.archived_at)
    throw new BuyListError("That project is archived. Pick another.", 400);
}

export function listBuyList(
  filter: { projectId?: string; status?: BuyListStatus; id?: string } = {}
): BuyListItem[] {
  return db
    .select({
      item: buyListItems,
      project: { id: projects.id, name: projects.name },
      added_by: users.name,
    })
    .from(buyListItems)
    .innerJoin(projects, eq(projects.id, buyListItems.project_id))
    .leftJoin(users, eq(users.onshape_user_id, buyListItems.created_by))
    .where(
      and(
        filter.id ? eq(buyListItems.id, filter.id) : undefined,
        filter.projectId
          ? eq(buyListItems.project_id, filter.projectId)
          : undefined,
        filter.status ? eq(buyListItems.status, filter.status) : undefined
      )
    )
    .orderBy(
      asc(sql`lower(${projects.name})`),
      asc(sql`lower(coalesce(${buyListItems.vendor}, ''))`),
      asc(sql`lower(${buyListItems.name})`),
      asc(buyListItems.id)
    )
    .all()
    .map(({ item, project, added_by }) => ({
      id: item.id,
      project,
      name: item.name,
      part_number: item.part_number,
      vendor: item.vendor,
      product_url: item.product_url,
      hawk_cad_url: item.hawk_cad_url,
      quantity: item.quantity,
      notes: item.notes,
      status: item.status,
      added_by,
      created_at: item.created_at,
      updated_at: item.updated_at,
    }));
}

const read = (id: string) => listBuyList({ id })[0]!;

/** The needed item for the same thing: its part number, else its name. */
function findNeeded(item: z.output<typeof newItem>) {
  return db
    .select()
    .from(buyListItems)
    .where(
      and(
        eq(buyListItems.project_id, item.project_id),
        eq(buyListItems.status, "needed"),
        item.part_number
          ? sql`lower(${buyListItems.part_number}) = lower(${item.part_number})`
          : and(
              isNull(buyListItems.part_number),
              sql`lower(${buyListItems.name}) = lower(${item.name})`
            )
      )
    )
    .get();
}

/**
 * Put one item on the list. A project lists the same needed part once: with
 * `replace`, listing it again sets the quantity and any other field given, so
 * a retry changes nothing; otherwise it is refused. Ordered and received items
 * are finished business and never change here.
 */
export function addBuyListItem(
  input: NewBuyListItem,
  actor: SessionActor,
  { replace = false } = {}
): { item: BuyListItem; previousQuantity: number | null } {
  const item = parse(newItem, input);
  requireProject(item.project_id);
  const existing = findNeeded(item);
  if (existing && !replace)
    throw new BuyListError(
      `Already on the list: ${existing.quantity} × ${existing.name}. Change its quantity instead.`,
      409
    );
  if (existing) {
    const given = Object.fromEntries(
      Object.entries(item).filter(([, value]) => value !== undefined)
    );
    db.update(buyListItems)
      .set(given)
      .where(eq(buyListItems.id, existing.id))
      .run();
    publishKanbanEvent({
      table: "buy_list",
      action: "update",
      id: existing.id,
    });
    return { item: read(existing.id), previousQuantity: existing.quantity };
  }
  const id = `buy-${crypto.randomUUID()}`;
  db.insert(buyListItems)
    .values({ ...item, id, created_by: actor.onshape_user_id })
    .run();
  publishKanbanEvent({ table: "buy_list", action: "insert", id });
  return { item: read(id), previousQuantity: null };
}

export function updateBuyListItem(
  id: string,
  input: BuyListChanges
): BuyListItem {
  const set = Object.fromEntries(
    Object.entries(parse(changes, input)).filter(
      ([, value]) => value !== undefined
    )
  ) as BuyListChanges;
  const current = db
    .select({ project_id: buyListItems.project_id })
    .from(buyListItems)
    .where(eq(buyListItems.id, id))
    .get();
  if (!current)
    throw new BuyListError("That item is no longer on the buy list.", 404);
  // An item may stay in a project that was archived after it was added.
  if (set.project_id && set.project_id !== current.project_id)
    requireProject(set.project_id);
  if (Object.keys(set).length) {
    db.update(buyListItems).set(set).where(eq(buyListItems.id, id)).run();
    publishKanbanEvent({ table: "buy_list", action: "update", id });
  }
  return read(id);
}

export function removeBuyListItem(id: string): void {
  const { changes: removed } = db
    .delete(buyListItems)
    .where(eq(buyListItems.id, id))
    .run();
  if (!removed)
    throw new BuyListError("That item is no longer on the buy list.", 404);
  publishKanbanEvent({ table: "buy_list", action: "delete", id });
}
