import "virtual:hawk-shop/server-only";

import { onshapeErrorResponse } from "~/lib/onshapeApi/auth";
import { logServerError } from "~/server/errors";
import { AssemblyLinkError } from "./onshape";
import { InstructionError } from "./repository";

/** The route answer for any error an instructions route can meet. */
export function instructionErrorResponse(
  error: unknown,
  fallback: string
): Response {
  if (error instanceof InstructionError)
    return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof AssemblyLinkError)
    return Response.json({ error: error.message }, { status: 400 });
  const errorId = logServerError("INSTRUCTIONS", error);
  const onshape = onshapeErrorResponse(error, {
    errorId,
    requestFailed: (failure) =>
      failure.status === 404
        ? {
            error:
              "Onshape couldn't find that assembly version. Check the link, and that the server's Onshape key can open the document.",
            status: 400,
          }
        : { error: failure.message, status: 502 },
  });
  if (onshape) return onshape;
  return Response.json({ error: fallback, errorId }, { status: 500 });
}

/** A JSON body as an object, or an empty one when it is missing or not JSON. */
export async function jsonBody(
  request: Request
): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}
