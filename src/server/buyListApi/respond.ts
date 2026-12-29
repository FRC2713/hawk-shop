import "virtual:hawk-shop/server-only";
import { requireSessionActor, type SessionActor } from "~/lib/sessionActor";
import { logServerError } from "~/server/errors";
import { BuyListError } from "./buyList";

/** Runs a buy list request for a signed-in member and answers its errors. */
export async function respond(
  run: (actor: SessionActor) => Response | Promise<Response>
): Promise<Response> {
  const actor = await requireSessionActor();
  if (actor instanceof Response) return actor;
  try {
    return await run(actor);
  } catch (error) {
    if (error instanceof BuyListError)
      return Response.json({ error: error.message }, { status: error.status });
    const errorId = logServerError("BUY LIST", error);
    return Response.json(
      { error: "Something went wrong with the buy list", errorId },
      { status: 500 }
    );
  }
}
