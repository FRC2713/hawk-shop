import type { APIRoute } from "astro";
import { requireSessionActor } from "~/lib/sessionActor";
import {
  getInstructionTemplate,
  updateInstructionTemplate,
} from "~/server/instructions/repository";
import {
  instructionErrorResponse,
  jsonBody,
} from "~/server/instructions/routes";

/** The team's default template text for new sets. */
export const GET: APIRoute = async () => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  return Response.json({ template: getInstructionTemplate() });
};

export const PUT: APIRoute = async ({ request }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  try {
    const body = await jsonBody(request);
    return Response.json({
      template: updateInstructionTemplate(
        {
          before_you_start: body.before_you_start,
          step_additions: body.step_additions,
        },
        actor
      ),
    });
  } catch (error) {
    return instructionErrorResponse(error, "Failed to save the template");
  }
};
