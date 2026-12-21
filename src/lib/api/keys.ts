/** The four ids that identify a Part Studio to `/api/onshape/parts`. */
type OnshapePartsScope = {
  documentId: string;
  instanceType: string;
  instanceId: string;
  elementId: string;
};

/**
 * Every React Query key used by the app.
 *
 * Nothing outside this file should write a key literal: the invalidation in a
 * mutation and the `useQuery` it is meant to refresh have to agree, and they
 * only agree by construction if they call the same function.
 *
 * The key strings are the ones the app has always used, so existing caches and
 * the `useKanbanRealtime` subscriber keep matching.
 */
export const queryKeys = {
  slack: {
    status: () => ["slack-status"] as const,
    settings: () => ["slack-settings"] as const,
    channels: () => ["slack-channels"] as const,
  },
  equipment: {
    all: () => ["equipment"] as const,
  },
  processes: {
    all: () => ["processes"] as const,
  },
  projects: {
    all: () => ["projects"] as const,
  },
  users: {
    /** Prefix of `byId`, so invalidating this also drops every single-user entry. */
    all: () => ["users"] as const,
    byId: (id: string) => ["users", id] as const,
  },
  kanban: {
    config: () => ["kanban-config"] as const,
    cards: () => ["kanban-cards"] as const,
    stationRoster: (id: string) =>
      ["kanban-cards", "station-roster", id] as const,
    machineQueue: (id: string) =>
      ["kanban-cards", "machine-queue", id] as const,
    cardDetails: (id: string) => ["kanban-cards", id] as const,
    // Outside "kanban-cards" so a board event never re-runs a failed backfill.
    cardSnapshot: (id: string) => ["kanban-card-snapshot", id] as const,
    columns: () => ["kanban-columns"] as const,
  },
  onshape: {
    partsScope: (params: OnshapePartsScope) =>
      [
        "onshape-parts",
        params.documentId,
        params.instanceType,
        params.instanceId,
        params.elementId,
      ] as const,
    /**
     * `withThumbnails` is part of the key on purpose: the two callers of
     * `/api/onshape/parts` ask for different payloads, and leaving it out let
     * whichever query ran first serve the other one from cache.
     */
    parts: (params: OnshapePartsScope, withThumbnails: boolean) =>
      [...queryKeys.onshape.partsScope(params), withThumbnails] as const,
    version: (documentId: string, versionId: string) =>
      ["onshape-version", documentId, versionId] as const,
  },
  instructions: {
    /** Prefix of `detail`, so invalidating it refreshes every open set too. */
    all: () => ["instructions"] as const,
    detail: (id: string) => ["instructions", id] as const,
    template: () => ["instructions-template"] as const,
  },
} as const;
