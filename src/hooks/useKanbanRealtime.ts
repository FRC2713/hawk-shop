import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "~/lib/api";

/**
 * Subscribes to `/api/kanban/events` and invalidates the cards and projects
 * queries whenever the server reports a change. EventSource reconnects on its own, so a server
 * restart heals without a page reload.
 */
export function useKanbanRealtime() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (typeof EventSource === "undefined") return;

    const source = new EventSource("/api/kanban/events");

    const refreshColumns = () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.kanban.config() });
      queryClient.invalidateQueries({ queryKey: queryKeys.kanban.columns() });
    };
    const onChange = (event: Event) => {
      if (event instanceof MessageEvent && event.type === "change") {
        const { table, id } = JSON.parse(event.data);
        if (table === "station_checkins") {
          queryClient.invalidateQueries({
            queryKey: queryKeys.kanban.stationRoster(id),
          });
          return;
        }
        if (table === "buy_list") {
          queryClient.invalidateQueries({ queryKey: queryKeys.buyList.all() });
          return;
        }
        if (table === "kanban_config") refreshColumns();
        // Buy list items show their project's name.
        if (table === "projects")
          queryClient.invalidateQueries({ queryKey: queryKeys.buyList.all() });
      } else {
        refreshColumns();
        queryClient.invalidateQueries({ queryKey: queryKeys.buyList.all() });
      }

      queryClient.invalidateQueries({ queryKey: queryKeys.kanban.cards() });
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() });
      queryClient.invalidateQueries({ queryKey: queryKeys.equipment.all() });
    };

    source.addEventListener("change", onChange);

    // A reconnect can miss events that landed while we were disconnected, so
    // refetch once the stream comes back up.
    source.addEventListener("ready", onChange);

    return () => {
      source.removeEventListener("change", onChange);
      source.removeEventListener("ready", onChange);
      source.close();
    };
  }, [queryClient]);
}
