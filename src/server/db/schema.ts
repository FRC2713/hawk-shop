import { sql } from "drizzle-orm";
import {
  check,
  real,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import type { ReleaseIssue } from "~/onshape_connector/utils/partEligibility";
import type { KanbanColumn } from "~/server/kanbanApi/columnTypes";

/**
 * Kanban column configuration stored as a JSON blob in `kanban_config`.
 * Columns are deliberately not a table — a card's `column_id` points at one of these ids.
 */
export type KanbanColumnConfig = KanbanColumn;

/**
 * All timestamps are ISO-8601 strings rather than SQLite integers, and every
 * column keeps its snake_case name as the TypeScript property too. That makes
 * Drizzle's inferred row types drop-in replacements for the hand-written
 * Supabase types the UI was built against — see ./types.ts.
 */
const now = () => new Date().toISOString();

/**
 * Snapshots taken before per-robot quantities were removed also carry
 * `quantity_per_robot`; nothing reads it.
 */
export type SlackReleasePayload = {
  machine: string | null;
  due_date: string | null;
  processes: string[];
  issues: Array<{ severity: string; message: string }>;
  onshape_url: string | null;
  /** Project name at release. Absent on snapshots taken before projects. */
  project?: string | null;
};

export const users = sqliteTable("users", {
  onshape_user_id: text("onshape_user_id").primaryKey(),
  name: text("name"),
  email: text("email"),
  created_at: text("created_at").notNull().$defaultFn(now),
  updated_at: text("updated_at").notNull().$defaultFn(now).$onUpdateFn(now),
});

export const processes = sqliteTable("processes", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description"),
  created_at: text("created_at").notNull().$defaultFn(now),
  updated_at: text("updated_at").notNull().$defaultFn(now).$onUpdateFn(now),
});

export const stationRoster = sqliteTable(
  "station_roster",
  {
    user_id: text("user_id")
      .notNull()
      .references(() => users.onshape_user_id, { onDelete: "cascade" }),
    process_id: text("process_id")
      .notNull()
      .references(() => processes.id, { onDelete: "cascade" }),
    shop_day: text("shop_day").notNull(),
    added_at: text("added_at").notNull().$defaultFn(now),
  },
  (table) => [
    primaryKey({ columns: [table.process_id, table.shop_day, table.user_id] }),
  ]
);

/** The built-in project for one-off parts. Seeded by migration; never renamed or archived. */
export const MISCELLANEOUS_PROJECT_ID = "project-miscellaneous";

/**
 * A named piece of work that released parts serve. Names are unique ignoring
 * case. Archived projects leave the release picker but stay on their cards.
 */
export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    archived_at: text("archived_at"),
    created_by: text("created_by"),
    created_at: text("created_at").notNull().$defaultFn(now),
    updated_at: text("updated_at").notNull().$defaultFn(now).$onUpdateFn(now),
  },
  (table) => [
    uniqueIndex("idx_projects_name_nocase").on(sql`lower(${table.name})`),
  ]
);

export const equipment = sqliteTable("equipment", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  location: text("location"),
  // "maintenance" flags the equipment; anything else means it is usable.
  status: text("status"),
  // Set together with status = "maintenance"; cleared with the flag.
  maintenance_note: text("maintenance_note"),
  maintenance_reported_by: text("maintenance_reported_by"),
  maintenance_reported_at: text("maintenance_reported_at"),
  // Most recent completed maintenance, retained across new problem reports.
  last_maintenance_at: text("last_maintenance_at"),
  documentation_url: text("documentation_url"),
  image_urls: text("image_urls", { mode: "json" }).$type<string[]>(),
  created_at: text("created_at").notNull().$defaultFn(now),
  updated_at: text("updated_at").notNull().$defaultFn(now).$onUpdateFn(now),
});

export const kanbanCards = sqliteTable(
  "kanban_cards",
  {
    id: text("id").primaryKey(),
    column_id: text("column_id").notNull(),
    title: text("title").notNull(),
    image_url: text("image_url"),
    assignee: text("assignee"),
    date_created: text("date_created").notNull().$defaultFn(now),
    date_updated: text("date_updated").notNull().$defaultFn(now),
    // Legacy free text from before cards linked to equipment. No longer
    // written; kept so unmatched values stay visible until a mentor picks a
    // machine. Ignored while machine_id is set.
    machine: text("machine"),
    // The equipment this card is assigned to; null waits in its process queue.
    machine_id: text("machine_id").references(() => equipment.id, {
      onDelete: "set null",
    }),
    // A mentor's place for this card in its machine queue, lowest first. Set
    // only by reordering; null follows the default order. Cleared when the
    // card's machine changes.
    queue_position: integer("queue_position"),
    due_date: text("due_date"),
    content: text("content"),
    release_issues: text("release_issues", { mode: "json" }).$type<
      ReleaseIssue[]
    >(),
    created_by: text("created_by"),
    // Legacy: no longer written or read. Kept so the table matches existing
    // databases; old rows keep their value.
    quantity_per_robot: integer("quantity_per_robot"),
    quantity_to_make: integer("quantity_to_make"),
    onshape_document_id: text("onshape_document_id"),
    onshape_instance_type: text("onshape_instance_type"),
    onshape_instance_id: text("onshape_instance_id"),
    onshape_element_id: text("onshape_element_id"),
    onshape_part_id: text("onshape_part_id"),
    onshape_version_id: text("onshape_version_id"),
    // The part's microversion when it was released. Cards are released only
    // from versions, so it never changes. Thumbnails are cached under it.
    onshape_microversion_id: text("onshape_microversion_id"),
    // Onshape facts captured at release so card details never call Onshape.
    // Null means never captured (backfilled once when details open); an empty
    // material means Onshape had none set.
    onshape_material: text("onshape_material"),
    onshape_version_name: text("onshape_version_name"),
    // Every card has exactly one project. No foreign key: SQLite cannot add
    // one with a non-null default, and projects are archived, never deleted.
    project_id: text("project_id").notNull().default(MISCELLANEOUS_PROJECT_ID),
  },
  (table) => [
    index("idx_kanban_cards_column_id").on(table.column_id),
    index("idx_kanban_cards_project_id").on(table.project_id),
    index("idx_kanban_cards_date_created").on(table.date_created),
    index("idx_kanban_cards_machine_id").on(table.machine_id),
  ]
);

// Permanent snapshots. No card foreign key: history survives card deletion.
export const statusHistory = sqliteTable(
  "status_history",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    card_id: text("card_id").notNull(),
    card_title: text("card_title").notNull(),
    from_column_id: text("from_column_id"),
    to_column_id: text("to_column_id").notNull(),
    from_status: text("from_status"),
    to_status: text("to_status").notNull(),
    from_column_index: integer("from_column_index"),
    to_column_index: integer("to_column_index").notNull(),
    actor_id: text("actor_id").notNull(),
    actor_name: text("actor_name").notNull(),
    device_id: text("device_id"),
    device_name: text("device_name"),
    moved_at: text("moved_at").notNull(),
  },
  (table) => [
    index("idx_status_history_card_moved_at").on(table.card_id, table.moved_at),
    index("idx_status_history_moved_at").on(table.moved_at),
  ]
);

// Why a reviewer sent a part back. Belongs to the card and goes with it.
export const reviewNotes = sqliteTable(
  "review_notes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    card_id: text("card_id")
      .notNull()
      .references(() => kanbanCards.id, { onDelete: "cascade" }),
    author_id: text("author_id").notNull(),
    author_name: text("author_name").notNull(),
    text: text("text").notNull(),
    created_at: text("created_at").notNull().$defaultFn(now),
  },
  (table) => [
    index("idx_review_notes_card_created_at").on(
      table.card_id,
      table.created_at
    ),
  ]
);

export const kanbanConfig = sqliteTable("kanban_config", {
  id: text("id").primaryKey(),
  columns: text("columns", { mode: "json" })
    .$type<KanbanColumnConfig[]>()
    .notNull(),
});

export const equipmentProcesses = sqliteTable(
  "equipment_processes",
  {
    equipment_id: text("equipment_id")
      .notNull()
      .references(() => equipment.id, { onDelete: "cascade" }),
    process_id: text("process_id")
      .notNull()
      .references(() => processes.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.equipment_id, table.process_id] }),
    index("idx_equipment_processes_equipment_id").on(table.equipment_id),
    index("idx_equipment_processes_process_id").on(table.process_id),
  ]
);

export const kanbanCardProcesses = sqliteTable(
  "kanban_card_processes",
  {
    card_id: text("card_id")
      .notNull()
      .references(() => kanbanCards.id, { onDelete: "cascade" }),
    process_id: text("process_id")
      .notNull()
      .references(() => processes.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.card_id, table.process_id] }),
    index("idx_kanban_card_processes_card_id").on(table.card_id),
    index("idx_kanban_card_processes_process_id").on(table.process_id),
  ]
);

/**
 * Cache of Onshape part thumbnails copied into local storage. `storage_path` is
 * relative to the uploads directory; `source_url` is the Onshape URL it came
 * from.
 *
 * Rows with a `microversion_id` are keyed by the real part
 * (`document_id`, `instance_type = "m"`, `instance_id` = microversion,
 * `element_id`, `part_id`) and are looked up by that. Legacy rows from before
 * microversion keys have a null `microversion_id`, a synthetic key, and are
 * looked up by `source_url`.
 */
export const partThumbnails = sqliteTable(
  "part_thumbnails",
  {
    document_id: text("document_id").notNull(),
    instance_type: text("instance_type").notNull(),
    instance_id: text("instance_id").notNull(),
    element_id: text("element_id").notNull(),
    part_id: text("part_id").notNull(),
    storage_path: text("storage_path").notNull(),
    source_url: text("source_url"),
    microversion_id: text("microversion_id"),
    created_at: text("created_at").notNull().$defaultFn(now),
  },
  (table) => [
    primaryKey({
      columns: [
        table.document_id,
        table.instance_type,
        table.instance_id,
        table.element_id,
        table.part_id,
      ],
    }),
    index("idx_part_thumbnails_source_url").on(table.source_url),
  ]
);

/**
 * Server-side cache of Onshape API responses.
 *
 * Onshape bills an **annual, company-wide** API allocation (a team on EDU
 * Enterprise gets 10,000 calls for the whole year, flat), so the scarce
 * resource is the call itself, not latency. Two students opening the same Part
 * Studio used to cost two calls; with this table it costs one.
 *
 * It lives in SQLite rather than memory on purpose — a container restart during
 * build season must not re-buy every response the team already paid for.
 *
 * `expires_at` is null for entries that can never go stale: a version or
 * microversion is frozen in Onshape, so parts fetched at `wvm=v` are immutable
 * for as long as the version exists.
 */
export const onshapeApiCache = sqliteTable(
  "onshape_api_cache",
  {
    cache_key: text("cache_key").primaryKey(),
    payload: text("payload").notNull(),
    created_at: text("created_at").notNull().$defaultFn(now),
    expires_at: text("expires_at"),
  },
  (table) => [index("idx_onshape_api_cache_expires_at").on(table.expires_at)]
);

/**
 * Per-day tally of Onshape calls actually issued vs. served from cache.
 *
 * Onshape's own usage page reports one number for the year with no endpoint
 * breakdown, which is not enough to find out what is spending the allocation.
 * `calls` counts requests that left the building; `hits` counts the ones this
 * cache absorbed.
 */
export const onshapeApiUsage = sqliteTable(
  "onshape_api_usage",
  {
    day: text("day").notNull(),
    label: text("label").notNull(),
    calls: integer("calls").notNull().default(0),
    hits: integer("hits").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.day, table.label] })]
);

/**
 * Latest `x-rate-limit-remaining` value Onshape sent, one row per endpoint
 * family (`label`, derived from the request path). Onshape appears to keep a
 * separate bucket per endpoint, so a single global number would mislead.
 * `remaining` is null when only a 402 without the header has been seen.
 */
export const onshapeApiRemaining = sqliteTable("onshape_api_remaining", {
  label: text("label").primaryKey(),
  remaining: integer("remaining"),
  observed_at: text("observed_at").notNull(),
  last_status: integer("last_status").notNull(),
});

/**
 * One Onshape webhook per document whose workspace the app reads (see
 * `~/lib/onshapeApi/webhooks`). `webhook_id` is Onshape's id. A repair pass
 * that finds the webhook gone registers it again and replaces the id.
 *
 * Upkeep evidence: `observed_part_studios` is JSON, one entry per Part Studio
 * of the document read from Onshape (not the cache): `{ [elementId]:
 * { fingerprint, observedAt } }`. `callback_hash` is a SHA-256 of the callback
 * URL the webhook was registered (or last verified) with, never the URL
 * itself, because the URL carries the secret.
 */
export const onshapeWebhooks = sqliteTable("onshape_webhooks", {
  document_id: text("document_id").primaryKey(),
  webhook_id: text("webhook_id").notNull(),
  registered_at: text("registered_at").notNull(),
  last_event_at: text("last_event_at"),
  last_checked_at: text("last_checked_at"),
  observed_part_studios: text("observed_part_studios"),
  callback_hash: text("callback_hash"),
});

/**
 * Single row (`id = 'default'`): when the last webhook repair pass started and
 * why, so the at-most-once-a-day limit survives a restart.
 */
export const onshapeWebhookUpkeepState = sqliteTable("onshape_webhook_upkeep", {
  id: text("id").primaryKey(),
  last_repair_at: text("last_repair_at").notNull(),
  last_repair_reason: text("last_repair_reason").notNull(),
  last_repair_document_id: text("last_repair_document_id"),
});

/**
 * Processes seeded on first boot so a fresh self-hosted install is usable
 * immediately. Mirrors migration 007 of the Postgres-era schema.
 */
export const SEED_PROCESSES = [
  {
    id: "process-cnc-milling",
    name: "CNC Milling",
    description: "Computer numerical control milling operations",
  },
  {
    id: "process-3d-printing",
    name: "3D Printing",
    description: "Additive manufacturing using 3D printers",
  },
  {
    id: "process-hand-tooling",
    name: "Hand Tooling",
    description: "Manual operations using hand tools",
  },
  {
    id: "process-measuring",
    name: "Measuring",
    description: "Measurement and inspection operations",
  },
  {
    id: "process-power-tooling",
    name: "Power Tooling",
    description: "Operations using power tools",
  },
  {
    id: "process-safety-equipment",
    name: "Safety Equipment",
    description: "Safety-related processes and equipment",
  },
  {
    id: "process-fastening",
    name: "Fastening",
    description: "Assembly and fastening operations",
  },
  {
    id: "process-material-processing",
    name: "Material Processing",
    description: "Material preparation and processing",
  },
  {
    id: "process-other",
    name: "Other",
    description: "Other manufacturing processes",
  },
];

export { DEFAULT_KANBAN_COLUMNS } from "~/server/kanbanApi/columnTypes";

export const slackConfig = sqliteTable("slack_config", {
  reports_enabled: integer("reports_enabled", { mode: "boolean" })
    .notNull()
    .default(false),
  reports_channel_id: text("reports_channel_id"),
  id: text("id").primaryKey(),
  channel_id: text("channel_id"),
  channel_name: text("channel_name"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  generation: integer("generation").notNull().default(0),
  updated_at: text("updated_at").notNull().$defaultFn(now),
});

// Pending snapshots intentionally have no card foreign key: deletion must not
// erase a status change that was already committed.
export const slackPending = sqliteTable("slack_pending", {
  delivery_group: integer("delivery_group"),
  id: integer("id").primaryKey({ autoIncrement: true }),
  card_id: text("card_id").notNull(),
  submitter_id: text("submitter_id"),
  submitter_name: text("submitter_name").notNull(),
  submitter_email: text("submitter_email"),
  old_column_id: text("old_column_id").notNull(),
  new_column_id: text("new_column_id").notNull(),
  old_status: text("old_status").notNull(),
  new_status: text("new_status").notNull(),
  title: text("title").notNull(),
  quantity_to_make: integer("quantity_to_make"),
  channel_id: text("channel_id").notNull(),
  generation: integer("generation").notNull(),
  created_at: text("created_at").notNull(),
  expires_at: text("expires_at").notNull(),
  next_attempt_at: text("next_attempt_at").notNull(),
  attempts: integer("attempts").notNull().default(0),
  error_code: text("error_code"),
  // "release" (the part's own message), "status" (a reply in its thread),
  // "removed" (a reply when the card is deleted) or "project" (an edit of the
  // part's message after its project changed).
  kind: text("kind").notNull().default("status"),
  // Who made the change, as shown in Slack. Not a mention.
  actor_name: text("actor_name"),
  // Release snapshot: part details captured with the card, so later edits or
  // deletion cannot change what the release message says.
  payload: text("payload", { mode: "json" }).$type<SlackReleasePayload>(),
  // Slack file ID of the uploaded thumbnail, "none" when the message goes out
  // without one. Uploading and posting happen on separate worker passes.
  file_id: text("file_id"),
});

// The Slack message each card's updates are threaded under, per channel.
// Kept while the card exists so later moves reply in the same thread.
export const slackThreads = sqliteTable(
  "slack_threads",
  {
    card_id: text("card_id").notNull(),
    channel_id: text("channel_id").notNull(),
    ts: text("ts").notNull(),
    // The thumbnail the message shows, so an edit can keep it. Null when the
    // message has no image.
    file_id: text("file_id"),
    created_at: text("created_at").notNull().$defaultFn(now),
  },
  (table) => [primaryKey({ columns: [table.card_id, table.channel_id] })]
);

// Shared by administrator test posts and automatic delivery; survives restart.
export const slackPostGate = sqliteTable("slack_post_gate", {
  id: text("id").primaryKey(),
  next_post_at: text("next_post_at").notNull(),
});

// Receipts also enforce the per-member limit after successful delivery.
export const problemReports = sqliteTable(
  "problem_reports",
  {
    id: text("id").primaryKey(),
    member_id: text("member_id").notNull(),
    channel_id: text("channel_id").notNull(),
    text: text("text").notNull(),
    created_at: text("created_at").notNull(),
    expires_at: text("expires_at").notNull(),
    next_attempt_at: text("next_attempt_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    error_code: text("error_code"),
    delivered_at: text("delivered_at"),
  },
  (table) => [
    index("problem_reports_member_created").on(
      table.member_id,
      table.created_at
    ),
  ]
);

// MCP OAuth follows Eye's grants and token lifecycle. Shop persists timestamps
// as ISO-8601 strings, including expiry values used only by the OAuth server.
export const oauthClients = sqliteTable("oauth_clients", {
  client_id: text("client_id").primaryKey(),
  client_name: text("client_name").notNull(),
  redirect_uris: text("redirect_uris").notNull(),
  created_at: text("created_at").notNull(),
  first_granted_at: text("first_granted_at"),
});
export const oauthPending = sqliteTable("oauth_pending", {
  id_hash: text("id_hash").primaryKey(),
  client_id: text("client_id")
    .notNull()
    .references(() => oauthClients.client_id, { onDelete: "cascade" }),
  subject: text("subject").notNull(),
  redirect_uri: text("redirect_uri").notNull(),
  code_challenge: text("code_challenge").notNull(),
  scope: text("scope").notNull(),
  state: text("state"),
  expires_at: text("expires_at").notNull(),
});
export const oauthGrants = sqliteTable(
  "oauth_grants",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    client_id: text("client_id")
      .notNull()
      .references(() => oauthClients.client_id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    redirect_uri: text("redirect_uri").notNull(),
    scope: text("scope").notNull(),
    created_at: text("created_at").notNull(),
    expires_at: text("expires_at").notNull(),
    last_used_at: text("last_used_at"),
    revoked_at: text("revoked_at"),
  },
  (table) => [index("oauth_grants_subject").on(table.subject, table.expires_at)]
);
export const oauthCodes = sqliteTable("oauth_codes", {
  code_hash: text("code_hash").primaryKey(),
  grant_id: integer("grant_id")
    .notNull()
    .references(() => oauthGrants.id, { onDelete: "cascade" }),
  redirect_uri: text("redirect_uri").notNull(),
  code_challenge: text("code_challenge").notNull(),
  expires_at: text("expires_at").notNull(),
  used_at: text("used_at"),
});
export const oauthTokens = sqliteTable(
  "oauth_tokens",
  {
    token_hash: text("token_hash").primaryKey(),
    grant_id: integer("grant_id")
      .notNull()
      .references(() => oauthGrants.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    expires_at: text("expires_at").notNull(),
    used_at: text("used_at"),
  },
  (table) => [
    index("oauth_tokens_grant").on(table.grant_id),
    check("oauth_tokens_kind", sql`${table.kind} IN ('access', 'refresh')`),
  ]
);
export const oauthAudit = sqliteTable(
  "oauth_audit",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    event: text("event").notNull(),
    subject: text("subject"),
    client_id: text("client_id"),
    grant_id: integer("grant_id"),
    detail: text("detail"),
  },
  (table) => [index("oauth_audit_at").on(table.at)]
);
export const oauthRateLimits = sqliteTable("oauth_rate_limits", {
  bucket: text("bucket").primaryKey(),
  tokens: real("tokens").notNull(),
  updated_at: text("updated_at").notNull(),
});

/**
 * Build instructions: one set per assembly version, made from Onshape's
 * assembly definition and a glTF export, with step text written by Claude.
 * Members own `before_you_start` and each step's `additions`; regenerating
 * replaces only Claude's text. See src/server/instructions/.
 */
export const instructionSets = sqliteTable(
  "instruction_sets",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    project_id: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    document_id: text("document_id").notNull(),
    version_id: text("version_id").notNull(),
    element_id: text("element_id").notNull(),
    assembly_name: text("assembly_name").notNull(),
    version_name: text("version_name"),
    // exporting → capturing → writing → ready, or failed at any step.
    status: text("status").notNull(),
    status_detail: text("status_detail"),
    status_at: text("status_at").notNull().$defaultFn(now),
    // Storage path of the glTF entry file, shared by sets of the same version.
    model_path: text("model_path"),
    overview_image_url: text("overview_image_url"),
    // How each assembly's parts slide apart along their mate axes
    // (ExplodeGroup[]); null for a set made before axes were read.
    explode: text("explode", { mode: "json" }).$type<unknown[]>(),
    summary: text("summary"),
    before_you_start: text("before_you_start").notNull().default(""),
    part_count: integer("part_count").notNull().default(0),
    written_with: text("written_with"),
    written_at: text("written_at"),
    created_by: text("created_by"),
    created_by_name: text("created_by_name"),
    created_at: text("created_at").notNull().$defaultFn(now),
    updated_at: text("updated_at").notNull().$defaultFn(now).$onUpdateFn(now),
  },
  (table) => [index("instruction_sets_created").on(table.created_at)]
);

/** One step per distinct sub-assembly, innermost first; the last is the
 * top-level assembly. JSON columns hold the parsed definition and Claude's text. */
export const instructionSteps = sqliteTable(
  "instruction_steps",
  {
    set_id: text("set_id")
      .notNull()
      .references(() => instructionSets.id, { onDelete: "cascade" }),
    step_key: text("step_key").notNull(),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    quantity: integer("quantity").notNull().default(1),
    node_names: text("node_names", { mode: "json" })
      .$type<string[]>()
      .notNull(),
    contents: text("contents", { mode: "json" }).notNull(),
    image_url: text("image_url"),
    title: text("title"),
    instructions: text("instructions", { mode: "json" }).$type<string[]>(),
    tips: text("tips", { mode: "json" }).$type<string[]>(),
    warnings: text("warnings", { mode: "json" }).$type<string[]>(),
    additions: text("additions").notNull().default(""),
  },
  (table) => [primaryKey({ columns: [table.set_id, table.step_key] })]
);

/** Every distinct part in a set, with its total quantity and picture. */
export const instructionParts = sqliteTable(
  "instruction_parts",
  {
    set_id: text("set_id")
      .notNull()
      .references(() => instructionSets.id, { onDelete: "cascade" }),
    part_key: text("part_key").notNull(),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    part_number: text("part_number"),
    quantity: integer("quantity").notNull(),
    standard: integer("standard", { mode: "boolean" }).notNull().default(false),
    node_names: text("node_names", { mode: "json" })
      .$type<string[]>()
      .notNull(),
    image_url: text("image_url"),
  },
  (table) => [primaryKey({ columns: [table.set_id, table.part_key] })]
);

/** The team's default template text, one row (`id = 'default'`). */
export const instructionTemplate = sqliteTable("instruction_template", {
  id: text("id").primaryKey(),
  before_you_start: text("before_you_start").notNull().default(""),
  step_additions: text("step_additions").notNull().default(""),
  updated_by: text("updated_by"),
  updated_at: text("updated_at").notNull().$defaultFn(now).$onUpdateFn(now),
});
