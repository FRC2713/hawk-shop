import { queryOptions } from "@tanstack/react-query";
import type {
  BuyListChanges,
  BuyListItem,
  NewBuyListItem,
} from "~/lib/buyList";
import { apiFetch } from "./client";
import { queryKeys } from "./keys";

export function buyListQuery() {
  return queryOptions({
    queryKey: queryKeys.buyList.all(),
    queryFn: async () =>
      (
        await apiFetch<{ items: BuyListItem[] }>("/api/buy-list", {
          fallbackError: "Failed to load the buy list",
        })
      ).items,
    staleTime: 60 * 1000,
  });
}

export async function addBuyListItem(item: NewBuyListItem) {
  return (
    await apiFetch<{ item: BuyListItem }>("/api/buy-list", {
      method: "POST",
      json: item,
      fallbackError: "Failed to add the item",
    })
  ).item;
}

export async function updateBuyListItem(id: string, changes: BuyListChanges) {
  return (
    await apiFetch<{ item: BuyListItem }>(
      `/api/buy-list/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        json: changes,
        fallbackError: "Failed to update the item",
      }
    )
  ).item;
}

export async function removeBuyListItem(id: string): Promise<void> {
  await apiFetch(`/api/buy-list/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallbackError: "Failed to remove the item",
  });
}
