import type { APIRoute } from "astro";
import { requireSessionActor } from "~/lib/sessionActor";
import {
  IMAGE_MAX_BYTES,
  saveInstructionImage,
} from "~/server/instructions/repository";
import { instructionErrorResponse } from "~/server/instructions/routes";

/**
 * One picture the browser rendered from the 3D model: form fields `kind`
 * (`overview`, `step` or `part`), `key` (step or part key) and `file` (PNG).
 */
export const POST: APIRoute = async ({ request, params }) => {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > IMAGE_MAX_BYTES + 64 * 1024)
    return Response.json(
      { error: "Pictures are at most 5 MB" },
      { status: 413 }
    );
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File))
      return Response.json({ error: "No picture provided" }, { status: 400 });
    const url = await saveInstructionImage(
      params.id!,
      form.get("kind"),
      form.get("key"),
      new Uint8Array(await file.arrayBuffer())
    );
    return Response.json({ url }, { status: 201 });
  } catch (error) {
    return instructionErrorResponse(error, "Failed to save the picture");
  }
};
