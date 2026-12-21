import type { APIRoute } from "astro";
import { requireSessionActor } from "~/lib/sessionActor";
import { regenerateInstructionSet } from "~/server/instructions/repository";
import {
  instructionErrorResponse,
  jsonBody,
} from "~/server/instructions/routes";

/**
 * Rewrite Claude's text, or retry what failed. `{ pictures: true }` retakes
 * the pictures first. Members' own text is kept either way.
 */
export const POST: APIRoute = async ({ request, params }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  try {
    const body = await jsonBody(request);
    return Response.json({
      set: regenerateInstructionSet(params.id!, {
        pictures: body.pictures === true,
      }),
    });
  } catch (error) {
    return instructionErrorResponse(error, "Failed to regenerate instructions");
  }
};
