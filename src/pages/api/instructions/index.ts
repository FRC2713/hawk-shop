import type { APIRoute } from "astro";
import { requireSessionActor } from "~/lib/sessionActor";
import { parseAssemblyLink } from "~/lib/instructions/shared";
import {
  createInstructionSet,
  listInstructionSets,
} from "~/server/instructions/repository";
import {
  instructionErrorResponse,
  jsonBody,
} from "~/server/instructions/routes";
import { instructionWriterConfigured } from "~/server/instructions/writer";

export const GET: APIRoute = async () => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  try {
    return Response.json({
      sets: listInstructionSets(),
      writer_available: instructionWriterConfigured(),
    });
  } catch (error) {
    return instructionErrorResponse(error, "Failed to list instructions");
  }
};

/**
 * Create a set from `{ link, title?, project_id? }`. Reads the assembly from
 * Onshape (cached for good per version) and starts the model export.
 */
export const POST: APIRoute = async ({ request }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  const body = await jsonBody(request);
  const link = parseAssemblyLink(
    typeof body.link === "string" ? body.link : ""
  );
  if (!link.ok) return Response.json({ error: link.error }, { status: 400 });
  try {
    const set = await createInstructionSet(
      link.ref,
      { title: body.title, project_id: body.project_id },
      actor
    );
    return Response.json({ set }, { status: 201 });
  } catch (error) {
    return instructionErrorResponse(error, "Failed to create instructions");
  }
};
