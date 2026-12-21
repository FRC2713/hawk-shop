import type { APIRoute } from "astro";
import { requireSessionActor } from "~/lib/sessionActor";
import {
  deleteInstructionSet,
  getInstructionSet,
  updateInstructionSet,
} from "~/server/instructions/repository";
import {
  instructionErrorResponse,
  jsonBody,
} from "~/server/instructions/routes";

export const GET: APIRoute = async ({ params }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  const set = getInstructionSet(params.id!);
  return set
    ? Response.json({ set })
    : Response.json({ error: "Instructions not found" }, { status: 404 });
};

/** Accepts `title`, `project_id` and `before_you_start`. */
export const PATCH: APIRoute = async ({ request, params }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  try {
    const body = await jsonBody(request);
    return Response.json({
      set: updateInstructionSet(params.id!, {
        title: body.title,
        project_id: body.project_id,
        before_you_start: body.before_you_start,
      }),
    });
  } catch (error) {
    return instructionErrorResponse(error, "Failed to update instructions");
  }
};

export const DELETE: APIRoute = async ({ params }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  try {
    await deleteInstructionSet(params.id!);
    return Response.json({ success: true });
  } catch (error) {
    return instructionErrorResponse(error, "Failed to delete instructions");
  }
};
