import "virtual:hawk-shop/server-only";
import { cacheKey, NEVER_EXPIRES } from "~/lib/onshapeApi/cache";
import { onshapeRead } from "~/lib/onshapeApi/gateway";
import type { BtMassPropertiesBulkInfo } from "~/lib/onshapeApi/generated-wrapper";
import {
  partStudioFingerprint,
  partStudioPath,
  type OnshapePart,
  type PartStudio,
} from "~/lib/onshapeApi/partStudioFreshness";
import { logServerError } from "~/server/errors";
import { thicknessFromInertia } from "./thickness";

const WORKSPACE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Each part's thickness in inches, by part id. One Onshape call covers the
 * whole Part Studio, and a version never needs a second.
 *
 * A workspace answer is stored under the fingerprint of the parts it was read
 * for, so it is read again only after a part changes. Versions keep their own
 * answer: a workspace can be edited between the two reads.
 *
 * Thickness only fills in a suggestion, so a failure leaves it unknown instead
 * of failing the panel.
 */
export async function partThicknesses(
  scope: PartStudio,
  parts: OnshapePart[]
): Promise<Map<string, number>> {
  const { documentId, instanceType, instanceId, elementId } = scope;
  const frozen = instanceType !== "w";
  try {
    const read = await onshapeRead<BtMassPropertiesBulkInfo | null>({
      label: "mass-properties",
      cache: {
        key: cacheKey(
          "mass-properties",
          documentId,
          instanceType,
          instanceId,
          elementId,
          frozen ? "" : partStudioFingerprint(parts)
        ),
        ttlMs: frozen ? NEVER_EXPIRES : WORKSPACE_TTL_MS,
      },
      request: {
        path: `/v12/partstudios/${partStudioPath(scope)}/massproperties`,
        query: { massAsGroup: false },
      },
    });
    return new Map(
      Object.entries(read?.bodies ?? {}).flatMap(([partId, body]) => {
        const thickness = thicknessFromInertia(body);
        return thickness === undefined ? [] : [[partId, thickness] as const];
      })
    );
  } catch (error) {
    logServerError("THICKNESS", error);
    return new Map();
  }
}
