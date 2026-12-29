import type { APIRoute } from "astro";
import { addBuyListItem, listBuyList } from "~/server/buyListApi/buyList";
import { respond } from "~/server/buyListApi/respond";

export const GET: APIRoute = () =>
  respond(() => Response.json({ items: listBuyList() }));

export const POST: APIRoute = ({ request }) =>
  respond(async (actor) => {
    const body = await request.json().catch(() => ({}));
    const { item } = addBuyListItem(body, actor);
    return Response.json({ item }, { status: 201 });
  });
