import type { APIRoute } from "astro";
import { requireSessionActor } from "~/lib/sessionActor";
import { finishCapture } from "~/server/instructions/repository";
import { instructionErrorResponse } from "~/server/instructions/routes";

/** The browser has uploaded every picture; move on to writing the steps. */
export const POST: APIRoute = async ({ params }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  try {
    return Response.json({ set: finishCapture(params.id!) });
  } catch (error) {
    return instructionErrorResponse(error, "Failed to finish the pictures");
  }
};
