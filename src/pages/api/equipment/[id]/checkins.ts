import type { APIRoute } from "astro";
import { and, asc, eq } from "drizzle-orm";
import { requireAuth } from "~/lib/requireAuth";
import { db } from "~/server/db/client";
import { stationCheckins, users } from "~/server/db/schema";
import { publishKanbanEvent } from "~/server/events/bus";
import { requireMachine } from "~/server/kanbanApi/machines";
import { workflowErrorResponse } from "~/server/kanbanApi/workflowResponses";
import { requireRosterMember, shopDay } from "~/server/stationRoster";

const checkins: APIRoute = async ({ request, params }) => {
  const unauthorized = await requireAuth();
  if (unauthorized) return unauthorized;
  try {
    const machineId = params.id!;
    const change = request.method === "POST" || request.method === "DELETE";
    const body = change ? await request.json().catch(() => null) : null;
    requireMachine(db, machineId);
    const day = shopDay();
    const here = and(
      eq(stationCheckins.machine_id, machineId),
      eq(stationCheckins.shop_day, day)
    );
    if (change) {
      const userId = body?.userId;
      requireRosterMember(userId);
      const remove = request.method === "DELETE";
      if (remove)
        db.delete(stationCheckins)
          .where(and(here, eq(stationCheckins.user_id, userId)))
          .run();
      else
        db.insert(stationCheckins)
          .values({ machine_id: machineId, user_id: userId, shop_day: day })
          .onConflictDoNothing()
          .run();
      publishKanbanEvent({
        table: "station_checkins",
        action: remove ? "delete" : "insert",
        id: machineId,
      });
    }
    const members = db
      .select({ onshape_user_id: users.onshape_user_id, name: users.name })
      .from(stationCheckins)
      .innerJoin(users, eq(users.onshape_user_id, stationCheckins.user_id))
      .where(here)
      .orderBy(asc(users.name), asc(users.onshape_user_id))
      .all();
    return Response.json({ shop_day: day, members });
  } catch (error) {
    return workflowErrorResponse("STATION CHECK-IN", error);
  }
};
export const GET = checkins;
export const POST = checkins;
export const DELETE = checkins;
