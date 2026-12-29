import "virtual:hawk-shop/server-only";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { partThumbnailHref, thumbnailProxyUrl } from "~/lib/api/onshape";
import { onshapeOperation, onshapeWrite } from "~/lib/onshapeApi/gateway";
import type { BtVersionInfo } from "~/lib/onshapeApi/generated-wrapper";
import {
  partStudioFreshness,
  type OnshapePart,
} from "~/lib/onshapeApi/partStudioFreshness";
import type { ReleaseRequest, ReleaseResponse } from "~/lib/releasePanel";
import type { SessionActor } from "~/lib/sessionActor";
import {
  materialSnapshot,
  versionNameSnapshot,
} from "~/server/kanbanApi/cardSnapshot";
import { createCard, UnknownProjectError } from "~/server/kanbanApi/cards";
import { db } from "~/server/db/client";
import { processes, projects } from "~/server/db/schema";
import { logServerError } from "~/server/errors";
import { cardsByPartNumber } from "../releasePanel.server";
import { findPart } from "../utils/findPart";
import { checkPartForRelease } from "../utils/partEligibility";
import { fetchPartsFromOnshape } from "../utils/partsQuery.server";
import { getCardVersionId } from "../utils/versionUtils";

const UNKNOWN_PROJECT = "That project no longer exists. Pick another.";

const id = z.string().min(1);
export const releaseRequestSchema = z.object({
  documentId: id,
  instanceType: z.enum(["w", "v"], {
    error: "Parts can only be released from an Onshape version or workspace.",
  }),
  instanceId: id,
  elementId: id,
  projectId: z.string({ error: "Pick a project" }).min(1, "Pick a project"),
  dueDate: z.iso.date().optional(),
  parts: z
    .array(
      z.object({
        partId: id,
        quantity: z
          .number()
          .int("Quantity must be a whole number")
          .positive("Make at least 1"),
        processIds: z.array(id).min(1, "Pick at least one process"),
        again: z.boolean().optional(),
      })
    )
    .min(1, "Pick a part to release")
    .refine(
      (parts) =>
        new Set(parts.map((part) => part.partId)).size === parts.length,
      "A part is listed twice"
    ),
}) satisfies z.ZodType<ReleaseRequest>;

function versionNameFor(parts: OnshapePart[]): string {
  const more = parts.length > 1 ? ` + ${parts.length - 1} more` : "";
  const when = new Date().toISOString().slice(0, 16).replace("T", " ");
  return `Release ${parts[0]!.partNumber}${more} (${when} UTC)`;
}

/** Cut a version of the workspace as it is now. */
async function createVersion(
  documentId: string,
  workspaceId: string,
  name: string
) {
  const version = await onshapeWrite<BtVersionInfo | null>({
    label: "version-create",
    request: {
      path: `/v12/documents/d/${encodeURIComponent(documentId)}/versions`,
      body: {
        documentId,
        workspaceId,
        name,
        description: "Created by Hawk Shop to release parts to manufacturing.",
      },
    },
  });
  if (!version?.id)
    throw new Error(
      "Onshape did not confirm the new version. Check the version history before releasing again."
    );
  return { id: version.id, name: version.name || name };
}

type StudioRelease = {
  elementId: string;
  parts: ReleaseRequest["parts"];
};
export type DocumentReleaseRequest = Omit<
  ReleaseRequest,
  "elementId" | "parts"
> & { studios: StudioRelease[] };
export type DocumentReleaseResponse = {
  createdVersion: ReleaseResponse["createdVersion"];
  studios: { elementId: string; results: ReleaseResponse["results"] }[];
};

/** Release parts from one Part Studio. See `releaseFromDocument`. */
export async function releaseParts(
  request: ReleaseRequest,
  actor: SessionActor
): Promise<ReleaseResponse> {
  const { elementId, parts, ...document } = request;
  const { createdVersion, studios } = await releaseFromDocument(
    { ...document, studios: [{ elementId, parts }] },
    actor
  );
  return { createdVersion, results: studios[0]!.results };
}

/**
 * Release parts to the board from one or more Part Studios of a document.
 * Every card still comes from a frozen version: a workspace release cuts one
 * first, then reads the parts back from it, so the card records what the shop
 * will build and not what the panel last showed. All the Part Studios share
 * that one version.
 *
 * Parts are checked before the version is cut, so a refused release leaves
 * nothing behind in Onshape. One part failing doesn't stop the others.
 */
export async function releaseFromDocument(
  request: DocumentReleaseRequest,
  actor: SessionActor
): Promise<DocumentReleaseResponse> {
  const { documentId, instanceType, instanceId } = request;
  const studios = request.studios.map(({ elementId, parts }) => {
    const results: ReleaseResponse["results"] = [];
    return {
      elementId,
      parts,
      results,
      scope: {
        documentId,
        elementId,
        instanceId,
        instanceType: instanceType as "w" | "v",
        elementType: "PARTSTUDIO",
      },
      fail(partId: string, error: string) {
        results.push({ partId, error });
        return [];
      },
    };
  });
  const answer = (
    createdVersion: DocumentReleaseResponse["createdVersion"]
  ): DocumentReleaseResponse => ({
    createdVersion,
    studios: studios.map(({ elementId, results }) => ({ elementId, results })),
  });

  const project = db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, request.projectId))
    .get();
  if (!project) {
    for (const { parts, fail } of studios)
      for (const { partId } of parts) fail(partId, UNKNOWN_PROJECT);
    return answer(null);
  }
  const processIds = new Set(
    db
      .select({ id: processes.id })
      .from(processes)
      .all()
      .map((process) => process.id)
  );

  const checked: ((typeof studios)[number] & {
    accepted: {
      wanted: ReleaseRequest["parts"][number];
      part: OnshapePart;
    }[];
    /** The parts as the version holds them, once it exists. */
    released: OnshapePart[];
  })[] = [];
  // Part numbers accepted from earlier Part Studios in this release. Their
  // cards don't exist yet, so the board can't catch the repeat.
  const taken = new Set<string>();
  for (const studio of studios) {
    const { scope, fail } = studio;
    const shown = await fetchPartsFromOnshape(scope);
    const cards = cardsByPartNumber(shown);
    const accepted = studio.parts.flatMap((wanted) => {
      const part = findPart(shown, wanted.partId);
      if (!part)
        return fail(
          wanted.partId,
          "This part is no longer in the Part Studio."
        );
      if (wanted.processIds.some((process) => !processIds.has(process)))
        return fail(
          wanted.partId,
          "One of the chosen processes no longer exists. Pick again."
        );
      const known = cards.get(part.partNumber ?? "") ?? [];
      const matchingCard =
        instanceType === "v"
          ? known.find((card) => {
              const version = getCardVersionId(card);
              return !version || version === instanceId;
            })
          : undefined;
      const errors = checkPartForRelease(part, { matchingCard }).filter(
        (issue) => issue.severity === "error"
      );
      if (errors.length)
        return fail(
          wanted.partId,
          errors.map((issue) => issue.message).join(" ")
        );
      if (known.length && !wanted.again)
        return fail(
          wanted.partId,
          "Someone already released this part number. Refresh, then use Release again if you need another."
        );
      if (taken.has(part.partNumber!) && !wanted.again)
        return fail(
          wanted.partId,
          "Another Part Studio in this release has a part with the same part number."
        );
      return [{ wanted, part }];
    });
    for (const { part } of accepted) taken.add(part.partNumber!);
    if (accepted.length) checked.push({ ...studio, accepted, released: shown });
  }
  if (!checked.length) return answer(null);

  let version: { id: string; name: string | undefined };
  let createdVersion: DocumentReleaseResponse["createdVersion"] = null;
  if (instanceType === "w") {
    // One budget check for every call, so a version is never cut and stranded.
    createdVersion = await onshapeOperation(async () => {
      const created = await createVersion(
        documentId,
        instanceId,
        versionNameFor(
          checked.flatMap(({ accepted }) => accepted.map(({ part }) => part))
        )
      );
      const failures: unknown[] = [];
      for (const studio of checked)
        try {
          studio.released = await fetchPartsFromOnshape({
            ...studio.scope,
            instanceType: "v",
            instanceId: created.id,
          });
        } catch (error) {
          failures.push(error);
          if (failures.length === checked.length) throw failures[0];
          const errorId = logServerError("RELEASE", error);
          for (const { wanted } of studio.accepted)
            studio.fail(
              wanted.partId,
              `Could not read this part from the new version. (Error ${errorId})`
            );
          studio.accepted = [];
        }
      return created;
    });
    version = createdVersion;
  } else {
    version = {
      id: instanceId,
      name: (await versionNameSnapshot(documentId, instanceId)) ?? undefined,
    };
  }

  for (const { elementId, scope, fail, results, accepted, released } of checked)
    for (const { wanted, part: before } of accepted) {
      const part = findPart(released, wanted.partId);
      if (
        !part ||
        part.partNumber !== before.partNumber ||
        materialSnapshot(part) !== materialSnapshot(before)
      ) {
        // The panel was showing an out-of-date read: the member approved
        // processes for a different part than the version holds.
        partStudioFreshness.discard(scope);
        fail(
          wanted.partId,
          "This part changed in Onshape after the panel loaded. Check it, then release again."
        );
        continue;
      }
      // Same microversion, same picture: reuse the one already paid for.
      const href = partThumbnailHref(
        before.microversionId && before.microversionId === part.microversionId
          ? before
          : part
      );
      try {
        const card = await createCard(
          {
            id: `card-${randomUUID()}`,
            title: part.partNumber!,
            releaseIssues: checkPartForRelease(part),
            imageUrl: href ? thumbnailProxyUrl({ url: href }) : "",
            processIds: wanted.processIds,
            projectId: request.projectId,
            quantityToMake: wanted.quantity,
            dueDate: request.dueDate,
            onshapeDocumentId: documentId,
            onshapeInstanceType: "v",
            onshapeInstanceId: version.id,
            onshapeElementId: elementId,
            onshapePartId: wanted.partId,
            onshapeVersionId: version.id,
            onshapeMicroversionId: part.microversionId,
            onshapeMaterial: materialSnapshot(part),
            onshapeVersionName: version.name,
          },
          actor
        );
        results.push({ partId: wanted.partId, cardId: card.id });
      } catch (error) {
        if (error instanceof UnknownProjectError)
          fail(wanted.partId, UNKNOWN_PROJECT);
        else {
          const errorId = logServerError("RELEASE", error);
          fail(wanted.partId, `Could not add this part. (Error ${errorId})`);
        }
      }
    }
  return answer(createdVersion);
}
