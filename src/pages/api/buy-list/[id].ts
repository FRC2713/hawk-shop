import type { APIRoute } from "astro";
import {
  removeBuyListItem,
  updateBuyListItem,
} from "~/server/buyListApi/buyList";
import { respond } from "~/server/buyListApi/respond";

export const PATCH: APIRoute = ({ request, params }) =>
  respond(async () => {
    const body = await request.json().catch(() => ({}));
    return Response.json({ item: updateBuyListItem(params.id!, body) });
  });

export const DELETE: APIRoute = ({ params }) =>
  respond(() => {
    removeBuyListItem(params.id!);
    return Response.json({ success: true });
  });
