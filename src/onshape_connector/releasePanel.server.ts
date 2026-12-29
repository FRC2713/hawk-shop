import "virtual:hawk-shop/server-only";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  partMicroversionOf,
  partThumbnailHref,
  thumbnailProxyUrl,
} from "~/lib/api/onshape";
import { groupBy } from "~/lib/groupBy";
import type { OnshapePart } from "~/lib/onshapeApi/partStudioFreshness";
import type { PanelPart, ReleasePanelData } from "~/lib/releasePanel";
import { db } from "~/server/db/client";
import {
  equipmentProcesses,
  kanbanCardProcesses,
  kanbanCards,
  processes as processesTable,
  projects,
} from "~/server/db/schema";
import { getKanbanColumns } from "~/server/kanbanApi/config";
import {
  inferProcesses,
  namedProcesses,
  needsThickness,
  type AvailableProcess,
} from "./utils/inferProcesses";
import { checkPartForRelease } from "./utils/partEligibility";
import { partThicknesses } from "./utils/partThickness.server";
import { fetchPartsFromOnshape } from "./utils/partsQuery.server";
import type { PartsPageSearchParams } from "./utils/types";
import { getCardVersionId } from "./utils/versionUtils";

/** Cards carrying each of these part numbers, newest first. */
export function cardsByPartNumber(parts: { partNumber?: string | null }[]) {
  const numbers = parts.flatMap((part) => part.partNumber || []);
  return groupBy(
    db
      .select()
      .from(kanbanCards)
      .where(inArray(kanbanCards.title, numbers))
      .orderBy(desc(kanbanCards.date_created))
      .all(),
    (card) => card.title
  );
}

function availableProcesses(): AvailableProcess[] {
  const withMachine = new Set(
    db
      .selectDistinct({ id: equipmentProcesses.process_id })
      .from(equipmentProcesses)
      .all()
      .map((row) => row.id)
  );
  return db
    .select({ id: processesTable.id, name: processesTable.name })
    .from(processesTable)
    .orderBy(processesTable.name)
    .all()
    .map((process) => ({
      ...process,
      hasMachine: withMachine.has(process.id),
    }));
}

/**
 * The project to fill in: the one the designer set on every part that names
 * one, else the one this document last released to.
 */
function defaultProject(documentId: string, parts: OnshapePart[]) {
  const open = db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(isNull(projects.archived_at))
    .all();
  const named = new Set(
    parts.flatMap((part) => part.project?.trim().toLowerCase() || [])
  );
  const match =
    named.size === 1 &&
    open.find((project) => named.has(project.name.trim().toLowerCase()));
  if (match) return match.id;
  return (
    db
      .select({ id: kanbanCards.project_id })
      .from(kanbanCards)
      .innerJoin(projects, eq(projects.id, kanbanCards.project_id))
      .where(
        and(
          eq(kanbanCards.onshape_document_id, documentId),
          isNull(projects.archived_at)
        )
      )
      .orderBy(desc(kanbanCards.date_created))
      .limit(1)
      .get()?.id ?? null
  );
}

/**
 * Everything the release panel shows, with each part's processes, quantity and
 * project already filled in. Costs at most two cached reads: the parts, and
 * their thickness when a metal solid has nothing better to go on.
 */
export async function releasePanel(
  scope: PartsPageSearchParams
): Promise<ReleasePanelData> {
  const parts = await fetchPartsFromOnshape(scope);
  const available = availableProcesses();
  const cards = cardsByPartNumber(parts);
  const columns = new Map(
    (await getKanbanColumns()).map((column) => [column.id, column.title])
  );
  const latestIds = [...cards.values()].map(([card]) => card!.id);
  const cardProcesses = groupBy(
    db
      .select()
      .from(kanbanCardProcesses)
      .where(inArray(kanbanCardProcesses.card_id, latestIds))
      .all(),
    (row) => row.card_id
  );

  const facts = parts.map((part) => {
    const material = part.material?.displayName ?? null;
    const last = part.partNumber && cards.get(part.partNumber)?.[0];
    // A changed material usually changes the process, so start over.
    const lastIds =
      last && (!last.onshape_material || last.onshape_material === material)
        ? (cardProcesses.get(last.id) ?? []).map((row) => row.process_id)
        : [];
    const known =
      namedProcesses(part.customProperties, available) ??
      (lastIds.length
        ? { processIds: lastIds, reason: "Same as its last release" }
        : null);
    return {
      known,
      material: material ?? undefined,
      hasFlatPattern: part.hasFlatPattern,
    };
  });
  const thicknesses = facts.some((part) => !part.known && needsThickness(part))
    ? await partThicknesses(scope, parts)
    : new Map<string, number>();

  return {
    processes: available.map(({ id, name }) => ({ id, name })),
    projectId: defaultProject(scope.documentId, parts),
    parts: parts.map((part, index): PanelPart => {
      const partId = part.partId || part.id || "";
      const material = part.material?.displayName ?? null;
      const known = (part.partNumber && cards.get(part.partNumber)) || [];
      // A card from this very version wins over a newer one from another.
      // Cards from before versions were recorded block every version.
      const exact =
        scope.instanceType === "v"
          ? known.find(
              (card) =>
                (getCardVersionId(card) ?? scope.instanceId) ===
                scope.instanceId
            )
          : undefined;
      const card = exact ?? known[0];
      const last = known[0];
      const guess =
        facts[index]!.known ??
        inferProcesses(
          { ...facts[index]!, thicknessInches: thicknesses.get(partId) },
          available
        );
      const href = partThumbnailHref(part);
      return {
        partId,
        name: part.name || `Part ${partId}`,
        partNumber: part.partNumber || null,
        material,
        isHidden: !!part.isHidden,
        thumbnailUrl: href
          ? thumbnailProxyUrl({
              url: href,
              part: partMicroversionOf(scope, part),
            })
          : null,
        // The version rule and duplicates are the panel's to explain, not a
        // fault of the part.
        issues: checkPartForRelease(part),
        released: card
          ? {
              cardId: card.id,
              status: columns.get(card.column_id) ?? card.column_id,
              versionName: card.onshape_version_name || null,
              sameVersion: !!exact,
            }
          : null,
        suggestion: {
          processIds: guess?.processIds ?? [],
          reason: guess?.reason ?? null,
          quantity: last?.quantity_to_make ?? 1,
        },
      };
    }),
  };
}
