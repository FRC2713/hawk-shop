import "virtual:hawk-shop/server-only";
import { onshapeOrigin } from "~/lib/onshapeApi/auth";
import { cacheKey, NEVER_EXPIRES } from "~/lib/onshapeApi/cache";
import { onshapeRead } from "~/lib/onshapeApi/gateway";
import type {
  BtBillOfMaterialsInfo,
  BtBillOfMaterialsRowInfo,
} from "~/lib/onshapeApi/generated-wrapper";
import {
  partStudioFreshness,
  partStudioPath,
  type PartStudio,
} from "~/lib/onshapeApi/partStudioFreshness";
import { getKanbanColumns } from "~/server/kanbanApi/config";
import { cardsByPartNumber } from "./releasePanel.server";

/**
 * How long a workspace assembly's parts list is reused. Long enough that a
 * conversation about one assembly costs one call, short enough that a part
 * added this morning shows up. Releasing checks every part again anyway.
 */
const WORKSPACE_TTL_MS = 15 * 60 * 1000;

/** An assembly tab, named the way a Part Studio is. */
export type Assembly = PartStudio;

/** A cell's text. Some properties arrive as objects, such as a material. */
function text(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value))
    return value.map(text).filter(Boolean).join(", ") || null;
  if (value && typeof value === "object") {
    const cell = value as Record<string, unknown>;
    return text(cell.displayName ?? cell.name ?? cell.value);
  }
  return null;
}

/** A whole count, or null when the cell isn't one (a cut length, say). */
function count(value: unknown): number | null {
  const number = Number(text(value) ?? NaN);
  return Number.isInteger(number) && number > 0 ? number : null;
}

const squash = (name: string | undefined) =>
  (name ?? "").toLowerCase().replace(/[^a-z]/g, "");

/** Reads one row's cells by property, whichever id Onshape gave the column. */
function columns(bom: BtBillOfMaterialsInfo) {
  const ids = new Map<string, string>();
  for (const header of bom.headers ?? [])
    for (const name of [squash(header.propertyName), squash(header.name)])
      if (header.id && name && !ids.has(name)) ids.set(name, header.id);
  return (row: BtBillOfMaterialsRowInfo, ...names: string[]): unknown => {
    for (const name of names) {
      const id = ids.get(name);
      const value = id && row.headerIdToValue?.[id];
      if (value !== undefined && value !== null && value !== "") return value;
    }
    return undefined;
  };
}

/** The assembly's flattened bill of materials: one call, however many parts. */
async function readBom(assembly: Assembly) {
  const { documentId, instanceType, instanceId, elementId } = assembly;
  return onshapeRead<BtBillOfMaterialsInfo | null>({
    label: "bom",
    cache: {
      key: cacheKey("bom", documentId, instanceType, instanceId, elementId),
      ttlMs: instanceType === "w" ? WORKSPACE_TTL_MS : NEVER_EXPIRES,
    },
    request: {
      path: `/v12/assemblies/${partStudioPath(assembly)}/bom`,
      query: { indented: false, generateIfAbsent: true },
    },
  });
}

/**
 * Where a row's part can be released from. A part of the assembly's own
 * document is at the assembly's workspace or version; a linked part is at the
 * version it was linked from. Anything else can't be named by a link.
 */
function partStudioOf(
  assembly: Assembly,
  row: BtBillOfMaterialsRowInfo
): PartStudio | null {
  const { documentId, elementId, partId, wvmType, wvmId } =
    row.itemSource ?? {};
  if (!documentId || !elementId || !partId) return null;
  if (documentId === assembly.documentId) return { ...assembly, elementId };
  return wvmType === "v" && wvmId
    ? { documentId, instanceType: "v", instanceId: wvmId, elementId }
    : null;
}

/**
 * Every item in an assembly, subassemblies included, with its total quantity
 * and whether its part number is already on the board. Costs one Onshape call,
 * so a member can see what is left before paying to open any Part Studio.
 */
export async function assemblyParts(assembly: Assembly) {
  const bom = await readBom(assembly);
  if (!Array.isArray(bom?.rows))
    throw new Error("Onshape returned no parts list for this assembly");
  const cell = columns(bom);
  const rows = bom.rows.map((row) => ({
    row,
    name: text(cell(row, "name")) ?? text(row.name) ?? "Unnamed item",
    partNumber: text(cell(row, "partnumber")),
    studio: partStudioOf(assembly, row),
  }));
  const cards = cardsByPartNumber(rows);
  const statuses = new Map(
    (await getKanbanColumns()).map((column) => [column.id, column.title])
  );
  const items = rows.map(({ row, name, partNumber, studio }) => {
    const known = (partNumber && cards.get(partNumber)) || [];
    const source = row.itemSource;
    return {
      name,
      partNumber,
      description: text(cell(row, "description")),
      material: text(cell(row, "material")),
      vendor: text(cell(row, "vendor", "supplier")),
      quantity: count(cell(row, "quantity", "qty")),
      isStandardContent: !!source?.isStandardContent,
      isLinked:
        !!source?.documentId && source.documentId !== assembly.documentId,
      partId: studio ? source!.partId! : null,
      partStudioUrl: studio
        ? `${onshapeOrigin()}/documents/${studio.documentId}/${studio.instanceType}/${studio.instanceId}/e/${studio.elementId}`
        : null,
      configuration: source?.configuration || null,
      released: known.length
        ? {
            cardId: known[0]!.id,
            status: statuses.get(known[0]!.column_id) ?? known[0]!.column_id,
            // Every card with this number, so two half batches add up.
            quantity: known.reduce(
              (sum, card) => sum + (card.quantity_to_make ?? 1),
              0
            ),
          }
        : null,
    };
  });
  const unread = new Set(
    rows.flatMap(({ studio }, i) =>
      studio &&
      !items[i]!.released &&
      !items[i]!.isStandardContent &&
      !partStudioFreshness.isCached(studio)
        ? [items[i]!.partStudioUrl]
        : []
    )
  );
  return { items, unreadPartStudios: unread.size };
}
