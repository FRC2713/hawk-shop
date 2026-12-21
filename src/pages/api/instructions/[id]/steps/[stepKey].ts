import type { APIRoute } from "astro";
import { requireSessionActor } from "~/lib/sessionActor";
import { updateStepAdditions } from "~/server/instructions/repository";
import {
  instructionErrorResponse,
  jsonBody,
} from "~/server/instructions/routes";

/** Saves a step's `additions`: the member-owned changes and additions text. */
export const PATCH: APIRoute = async ({ request, params }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  try {
    const body = await jsonBody(request);
    return Response.json({
      step: updateStepAdditions(params.id!, params.stepKey!, body.additions),
    });
  } catch (error) {
    return instructionErrorResponse(error, "Failed to save the step");
  }
};
