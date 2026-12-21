import "virtual:hawk-shop/server-only";

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "~/server/db/client";
import {
  instructionParts,
  instructionSets,
  instructionSteps,
  instructionTemplate,
  projects,
} from "~/server/db/schema";
import { actorName, type SessionActor } from "~/lib/sessionActor";
import type {
  AssemblyRef,
  ExplodeGroup,
  InstructionStatus,
  StepContents,
} from "~/lib/instructions/shared";
import { logger } from "~/lib/logger";
import {
  deleteFileByUrl,
  publicUrlForStoragePath,
  readStoredFile,
  resolveStoragePath,
  saveFile,
  storagePathFromUrl,
} from "~/server/storage/files";
import { buildExplodePlan } from "./explode";
import { buildInstructionPlan } from "./plan";
import {
  ensureAssemblyModel,
  readAssemblyDefinition,
  readAssemblyName,
  readVersionName,
} from "./onshape";
import {
  instructionWriterConfigured,
  writeInstructions,
  type WriterImage,
} from "./writer";

/** A rejected change, with the HTTP status the route should answer. */
export class InstructionError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
  }
}

export const TITLE_MAX_LENGTH = 100;
export const BEFORE_YOU_START_MAX_LENGTH = 8000;
export const ADDITIONS_MAX_LENGTH = 4000;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** A job older than this with nothing running was cut off by a restart. */
const STALE_JOB_MS = 15 * 60 * 1000;

const TEMPLATE_ID = "default";

export type InstructionTemplate = {
  before_you_start: string;
  step_additions: string;
  updated_by: string | null;
  updated_at: string | null;
};

export type InstructionSetSummary = Omit<
  typeof instructionSets.$inferSelect,
  "summary" | "before_you_start" | "explode"
> & {
  project_name: string | null;
  status: InstructionStatus;
  model_url: string | null;
  writer_available: boolean;
};

export type InstructionStep = Omit<
  typeof instructionSteps.$inferSelect,
  "contents"
> & { contents: StepContents };

export type InstructionPart = typeof instructionParts.$inferSelect;

export type InstructionSetDetail = InstructionSetSummary & {
  summary: string | null;
  before_you_start: string;
  explode: ExplodeGroup[] | null;
  steps: InstructionStep[];
  parts: InstructionPart[];
};

const globalForJobs = globalThis as unknown as {
  __instructionJobs?: Map<string, Promise<void>>;
};
const jobs = (globalForJobs.__instructionJobs ??= new Map());

/** Wait for a set's background job (tests). */
export function instructionJob(id: string): Promise<void> | undefined {
  return jobs.get(id);
}

function normalizeText(value: unknown, max: number, field: string): string {
  if (typeof value !== "string")
    throw new InstructionError(`${field} must be text`, 400);
  const text = value.replace(/\r\n/g, "\n").trim();
  if (text.length > max)
    throw new InstructionError(`${field} is at most ${max} characters`, 400);
  return text;
}

function normalizeTitle(value: unknown): string {
  const title = normalizeText(value, TITLE_MAX_LENGTH, "Title").replace(
    /\s+/g,
    " "
  );
  if (!title) throw new InstructionError("Title is required", 400);
  return title;
}

function normalizeProject(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string")
    throw new InstructionError("Project must be a project id", 400);
  const project = db
    .select()
    .from(projects)
    .where(eq(projects.id, value))
    .get();
  if (!project) throw new InstructionError("That project doesn't exist", 400);
  return project.id;
}

export function getInstructionTemplate(): InstructionTemplate {
  const row = db
    .select()
    .from(instructionTemplate)
    .where(eq(instructionTemplate.id, TEMPLATE_ID))
    .get();
  return {
    before_you_start: row?.before_you_start ?? "",
    step_additions: row?.step_additions ?? "",
    updated_by: row?.updated_by ?? null,
    updated_at: row?.updated_at ?? null,
  };
}

/** The team's default text. Changing it affects only sets created afterwards. */
export function updateInstructionTemplate(
  changes: { before_you_start?: unknown; step_additions?: unknown },
  actor: SessionActor
): InstructionTemplate {
  const current = getInstructionTemplate();
  const next = {
    before_you_start:
      changes.before_you_start === undefined
        ? current.before_you_start
        : normalizeText(
            changes.before_you_start,
            BEFORE_YOU_START_MAX_LENGTH,
            "Before you start"
          ),
    step_additions:
      changes.step_additions === undefined
        ? current.step_additions
        : normalizeText(
            changes.step_additions,
            ADDITIONS_MAX_LENGTH,
            "Changes and additions"
          ),
  };
  db.insert(instructionTemplate)
    .values({ id: TEMPLATE_ID, ...next, updated_by: actorName(actor) })
    .onConflictDoUpdate({
      target: instructionTemplate.id,
      set: { ...next, updated_by: actorName(actor) },
    })
    .run();
  return getInstructionTemplate();
}

function effectiveStatus(row: typeof instructionSets.$inferSelect): {
  status: InstructionStatus;
  status_detail: string | null;
} {
  const status = row.status as InstructionStatus;
  if (
    (status === "exporting" || status === "writing") &&
    !jobs.has(row.id) &&
    Date.now() - Date.parse(row.status_at) > STALE_JOB_MS
  )
    return {
      status: "failed",
      status_detail: "The server stopped while working on this set. Try again.",
    };
  return { status, status_detail: row.status_detail };
}

function summarize(
  row: typeof instructionSets.$inferSelect,
  projectName: string | null
): InstructionSetSummary {
  const {
    summary: _summary,
    before_you_start: _before,
    explode: _explode,
    ...rest
  } = row;
  return {
    ...rest,
    ...effectiveStatus(row),
    project_name: projectName,
    model_url: row.model_path ? publicUrlForStoragePath(row.model_path) : null,
    writer_available: instructionWriterConfigured(),
  };
}

export function listInstructionSets(): InstructionSetSummary[] {
  return db
    .select({ set: instructionSets, project_name: projects.name })
    .from(instructionSets)
    .leftJoin(projects, eq(projects.id, instructionSets.project_id))
    .orderBy(desc(instructionSets.created_at))
    .all()
    .map((row) => summarize(row.set, row.project_name));
}

export function countInstructionSets(): number {
  return (
    db
      .select({ count: sql<number>`count(*)` })
      .from(instructionSets)
      .get()?.count ?? 0
  );
}

export function getInstructionSet(id: string): InstructionSetDetail | null {
  const row = db
    .select({ set: instructionSets, project_name: projects.name })
    .from(instructionSets)
    .leftJoin(projects, eq(projects.id, instructionSets.project_id))
    .where(eq(instructionSets.id, id))
    .get();
  if (!row) return null;
  const steps = db
    .select()
    .from(instructionSteps)
    .where(eq(instructionSteps.set_id, id))
    .orderBy(asc(instructionSteps.position))
    .all()
    .map((step) => ({ ...step, contents: step.contents as StepContents }));
  const parts = db
    .select()
    .from(instructionParts)
    .where(eq(instructionParts.set_id, id))
    .orderBy(asc(instructionParts.position))
    .all();
  return {
    ...summarize(row.set, row.project_name),
    summary: row.set.summary,
    before_you_start: row.set.before_you_start,
    explode: (row.set.explode as ExplodeGroup[] | null) ?? null,
    steps,
    parts,
  };
}

function requireSet(id: string): InstructionSetDetail {
  const set = getInstructionSet(id);
  if (!set) throw new InstructionError("Instructions not found", 404);
  return set;
}

function setStatus(
  id: string,
  status: InstructionStatus,
  detail: string | null = null
) {
  db.update(instructionSets)
    .set({ status, status_detail: detail, status_at: new Date().toISOString() })
    .where(eq(instructionSets.id, id))
    .run();
}

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function runJob(id: string, job: () => Promise<void>) {
  if (jobs.has(id)) return;
  const run = job()
    .catch((error) =>
      logger.error(`[INSTRUCTIONS] Job for ${id} failed:`, error)
    )
    .finally(() => jobs.delete(id));
  jobs.set(id, run);
}

function startExport(id: string, ref: AssemblyRef) {
  setStatus(id, "exporting");
  runJob(id, async () => {
    try {
      const modelPath = await ensureAssemblyModel(ref);
      db.update(instructionSets)
        .set({ model_path: modelPath })
        .where(eq(instructionSets.id, id))
        .run();
      setStatus(id, "capturing");
    } catch (error) {
      setStatus(
        id,
        "failed",
        failureMessage(error, "Couldn't export the 3D model.")
      );
      throw error;
    }
  });
}

async function loadImage(
  url: string | null,
  label: string
): Promise<WriterImage | null> {
  const storagePath = storagePathFromUrl(url);
  if (!storagePath) return null;
  const data = await readStoredFile(storagePath);
  return data ? { label, mediaType: "image/png", data } : null;
}

function startWriting(id: string) {
  setStatus(id, "writing");
  runJob(id, async () => {
    try {
      const set = requireSet(id);
      const result = await writeInstructions({
        title: set.title,
        assemblyName: set.assembly_name,
        versionName: set.version_name,
        overview: await loadImage(
          set.overview_image_url,
          "Exploded view of the whole assembly:"
        ),
        steps: await Promise.all(
          set.steps.map(async (step) => ({
            stepKey: step.step_key,
            name: step.name,
            quantity: step.quantity,
            contents: step.contents,
            image: await loadImage(
              step.image_url,
              `Picture for step_key ${step.step_key} (${step.name}):`
            ),
          }))
        ),
        parts: await Promise.all(
          set.parts.map(async (part) => ({
            name: part.name,
            partNumber: part.part_number,
            quantity: part.quantity,
            standard: part.standard,
            image: await loadImage(part.image_url, `Part: ${part.name}`),
          }))
        ),
      });
      const written = new Map(
        result.steps.map((step) => [step.step_key, step])
      );
      const writtenAt = new Date().toISOString();
      db.transaction((tx) => {
        for (const step of set.steps) {
          const text = written.get(step.step_key);
          tx.update(instructionSteps)
            .set({
              title: text?.title.trim() || null,
              instructions:
                text?.instructions.map((line) => line.trim()).filter(Boolean) ??
                null,
              tips:
                text?.tips.map((line) => line.trim()).filter(Boolean) ?? null,
              warnings:
                text?.warnings.map((line) => line.trim()).filter(Boolean) ??
                null,
            })
            .where(
              and(
                eq(instructionSteps.set_id, id),
                eq(instructionSteps.step_key, step.step_key)
              )
            )
            .run();
        }
        tx.update(instructionSets)
          .set({
            summary: result.summary.trim() || null,
            written_with: result.model,
            written_at: writtenAt,
            status: "ready",
            status_detail: null,
            status_at: writtenAt,
          })
          .where(eq(instructionSets.id, id))
          .run();
      });
    } catch (error) {
      setStatus(
        id,
        "failed",
        failureMessage(error, "Couldn't write the steps.")
      );
      throw error;
    }
  });
}

/**
 * Read the assembly from Onshape, save its steps and parts, and start the
 * model export. The set opens straight away; the export finishes in the
 * background and the set's page takes the pictures once it has.
 */
export async function createInstructionSet(
  ref: AssemblyRef,
  input: { title?: unknown; project_id?: unknown },
  actor: SessionActor
): Promise<InstructionSetDetail> {
  const projectId = normalizeProject(input.project_id);
  const assemblyName = await readAssemblyName(ref);
  const title =
    input.title === undefined || input.title === null || input.title === ""
      ? assemblyName.slice(0, TITLE_MAX_LENGTH)
      : normalizeTitle(input.title);
  const [definition, versionName] = await Promise.all([
    readAssemblyDefinition(ref),
    readVersionName(ref),
  ]);
  const plan = buildInstructionPlan(definition, assemblyName);
  if (!plan.parts.length)
    throw new InstructionError(
      "That assembly has no parts in this version.",
      400
    );
  const template = getInstructionTemplate();
  const id = randomUUID();
  db.transaction((tx) => {
    tx.insert(instructionSets)
      .values({
        id,
        title,
        project_id: projectId,
        document_id: ref.documentId,
        version_id: ref.versionId,
        element_id: ref.elementId,
        assembly_name: assemblyName,
        version_name: versionName,
        status: "exporting",
        before_you_start: template.before_you_start,
        explode: buildExplodePlan(definition),
        part_count: plan.parts.reduce((sum, part) => sum + part.quantity, 0),
        created_by: actor.onshape_user_id,
        created_by_name: actorName(actor, tx),
      })
      .run();
    plan.steps.forEach((step, position) =>
      tx
        .insert(instructionSteps)
        .values({
          set_id: id,
          step_key: step.stepKey,
          position,
          name: step.name,
          quantity: step.quantity,
          node_names: step.nodeNames,
          contents: step.contents,
          additions: template.step_additions,
        })
        .run()
    );
    plan.parts.forEach((part, position) =>
      tx
        .insert(instructionParts)
        .values({
          set_id: id,
          part_key: part.key,
          position,
          name: part.name,
          part_number: part.partNumber,
          quantity: part.quantity,
          standard: part.standard,
          node_names: part.nodeNames,
        })
        .run()
    );
  });
  startExport(id, ref);
  return requireSet(id);
}

export function updateInstructionSet(
  id: string,
  changes: { title?: unknown; project_id?: unknown; before_you_start?: unknown }
): InstructionSetDetail {
  requireSet(id);
  const values: Partial<typeof instructionSets.$inferInsert> = {};
  if (changes.title !== undefined) values.title = normalizeTitle(changes.title);
  if (changes.project_id !== undefined)
    values.project_id = normalizeProject(changes.project_id);
  if (changes.before_you_start !== undefined)
    values.before_you_start = normalizeText(
      changes.before_you_start,
      BEFORE_YOU_START_MAX_LENGTH,
      "Before you start"
    );
  if (Object.keys(values).length)
    db.update(instructionSets)
      .set(values)
      .where(eq(instructionSets.id, id))
      .run();
  return requireSet(id);
}

/** A member's changes and additions for one step. Claude never rewrites them. */
export function updateStepAdditions(
  id: string,
  stepKey: string,
  additions: unknown
): InstructionStep {
  const text = normalizeText(
    additions,
    ADDITIONS_MAX_LENGTH,
    "Changes and additions"
  );
  const updated = db
    .update(instructionSteps)
    .set({ additions: text })
    .where(
      and(
        eq(instructionSteps.set_id, id),
        eq(instructionSteps.step_key, stepKey)
      )
    )
    .returning()
    .get();
  if (!updated) throw new InstructionError("Step not found", 404);
  return { ...updated, contents: updated.contents as StepContents };
}

export async function deleteInstructionSet(id: string): Promise<void> {
  requireSet(id);
  if (jobs.has(id))
    throw new InstructionError(
      "Wait until this set finishes working, then delete it.",
      409
    );
  db.delete(instructionSets).where(eq(instructionSets.id, id)).run();
  // Pictures belong to the set; the exported model is shared by version.
  const directory = resolveStoragePath(`instructions/sets/${id}`);
  if (directory) await rm(directory, { recursive: true, force: true });
}

export type ImageKind = "overview" | "step" | "part";

function isPng(bytes: Uint8Array): boolean {
  return (
    bytes.length > 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

/** Save one picture the browser rendered, replacing the one it had. */
export async function saveInstructionImage(
  id: string,
  kind: unknown,
  key: unknown,
  bytes: Uint8Array
): Promise<string> {
  const set = requireSet(id);
  if (kind !== "overview" && kind !== "step" && kind !== "part")
    throw new InstructionError("Unknown picture kind", 400);
  if (bytes.length > IMAGE_MAX_BYTES)
    throw new InstructionError("Pictures are at most 5 MB", 400);
  if (!isPng(bytes)) throw new InstructionError("Pictures must be PNG", 400);
  let previous: string | null;
  let target: string;
  if (kind === "overview") {
    previous = set.overview_image_url;
    target = "overview";
  } else if (kind === "step") {
    const step = set.steps.find((item) => item.step_key === key);
    if (!step) throw new InstructionError("Step not found", 404);
    previous = step.image_url;
    target = `step-${step.step_key}`;
  } else {
    const part = set.parts.find((item) => item.part_key === key);
    if (!part) throw new InstructionError("Part not found", 404);
    previous = part.image_url;
    target = `part-${part.part_key}`;
  }
  const url = await saveFile(
    `instructions/sets/${id}/${target}-${randomUUID().slice(0, 8)}.png`,
    Buffer.from(bytes)
  );
  if (!url) throw new Error("Couldn't save the picture.");
  if (kind === "overview")
    db.update(instructionSets)
      .set({ overview_image_url: url })
      .where(eq(instructionSets.id, id))
      .run();
  else if (kind === "step")
    db.update(instructionSteps)
      .set({ image_url: url })
      .where(
        and(
          eq(instructionSteps.set_id, id),
          eq(instructionSteps.step_key, key as string)
        )
      )
      .run();
  else
    db.update(instructionParts)
      .set({ image_url: url })
      .where(
        and(
          eq(instructionParts.set_id, id),
          eq(instructionParts.part_key, key as string)
        )
      )
      .run();
  await deleteFileByUrl(previous);
  return url;
}

/**
 * The browser finished taking pictures. With Claude configured the set moves
 * on to writing; without it the set is ready with the parsed steps alone.
 */
export function finishCapture(id: string): InstructionSetDetail {
  const set = requireSet(id);
  if (set.status !== "capturing")
    throw new InstructionError("This set isn't waiting for pictures.", 409);
  if (instructionWriterConfigured()) startWriting(id);
  else setStatus(id, "ready");
  return requireSet(id);
}

/**
 * Rewrite Claude's text for a ready or failed set, or retry whatever failed.
 * `pictures: true` sends the set back to take its pictures again first.
 */
export function regenerateInstructionSet(
  id: string,
  options: { pictures?: boolean } = {}
): InstructionSetDetail {
  const set = requireSet(id);
  if (set.status === "exporting" || set.status === "writing")
    throw new InstructionError("This set is still working.", 409);
  if (!set.model_path) {
    startExport(id, {
      documentId: set.document_id,
      versionId: set.version_id,
      elementId: set.element_id,
    });
  } else if (options.pictures || !set.overview_image_url) {
    setStatus(id, "capturing");
  } else if (instructionWriterConfigured()) {
    startWriting(id);
  } else {
    throw new InstructionError(
      "Claude isn't set up on this server. Ask the operator to set ANTHROPIC_API_KEY.",
      409
    );
  }
  return requireSet(id);
}
