import type { APIRoute } from "astro";
import { onshapeErrorResponse } from "~/lib/onshapeApi/auth";
import { requireAuth } from "~/lib/requireAuth";
import { requireSessionActor } from "~/lib/sessionActor";
import {
  releaseParts,
  releaseRequestSchema,
} from "~/onshape_connector/actions/releaseParts";
import { releasePanel } from "~/onshape_connector/releasePanel.server";
import { logServerError } from "~/server/errors";

function failure(error: unknown, fallback: string): Response {
  const errorId = logServerError("RELEASE", error);
  return (
    onshapeErrorResponse(error, { errorId }) ??
    Response.json(
      { error: error instanceof Error ? error.message : fallback, errorId },
      { status: 500 }
    )
  );
}

/** What the release panel shows for one Part Studio. */
export const GET: APIRoute = async ({ request }) => {
  // A cache hit never reaches Onshape, so this route gates itself.
  const unauthorized = await requireAuth();
  if (unauthorized) return unauthorized;
  const params = new URL(request.url).searchParams;
  const documentId = params.get("documentId");
  const instanceType = params.get("instanceType");
  const instanceId = params.get("instanceId");
  const elementId = params.get("elementId");
  if (
    !documentId ||
    !instanceId ||
    !elementId ||
    (instanceType !== "w" && instanceType !== "v" && instanceType !== "m")
  )
    return Response.json(
      { error: "Missing required parameters" },
      { status: 400 }
    );
  try {
    return Response.json(
      await releasePanel({
        documentId,
        instanceType,
        instanceId,
        elementId,
        elementType: "PARTSTUDIO",
      })
    );
  } catch (error) {
    return failure(error, "Failed to load parts");
  }
};

/** Release one or more parts. Per-part refusals come back in `results`. */
export const POST: APIRoute = async ({ request }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  const parsed = releaseRequestSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success)
    return Response.json(
      { error: parsed.error.issues.map((issue) => issue.message).join(". ") },
      { status: 400 }
    );
  try {
    return Response.json(await releaseParts(parsed.data, actor));
  } catch (error) {
    return failure(error, "Failed to release parts");
  }
};
