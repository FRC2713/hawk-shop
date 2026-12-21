import { queryOptions } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { queryKeys } from "./keys";

export type StationMember = { onshape_user_id: string; name: string | null };
type Roster = { shop_day: string; members: StationMember[] };
const path = (id: string) =>
  `/api/equipment/${encodeURIComponent(id)}/checkins`;
export function stationRosterQuery(id: string) {
  return queryOptions({
    queryKey: queryKeys.kanban.stationRoster(id),
    queryFn: () =>
      apiFetch<Roster>(path(id), {
        fallbackError: "Failed to load check-ins",
      }),
  });
}
export function removeStationMember(machineId: string, userId: string) {
  return apiFetch<Roster>(path(machineId), {
    method: "DELETE",
    json: { userId },
    fallbackError: "Failed to check out",
  });
}

export function pickStationMember(machineId: string, userId: string) {
  return apiFetch<Roster>(path(machineId), {
    method: "POST",
    json: { userId },
    fallbackError: "Failed to check in",
  });
}
