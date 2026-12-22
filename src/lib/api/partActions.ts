import { ApiError, redirectToSignIn } from "./client";
import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "./keys";
import type { ActionResponse } from "~/onshape_connector/utils/types";

/**
 * `/api/mfg/parts/actions` — the one endpoint that does not go through
 * `apiFetch`.
 *
 * It answers a rejected operation with HTTP 400 (503 for a part-number edit
 * refused by the daily Onshape ceiling) *and* a `{ success: false, error }`
 * body, and the UI wants that body: the error is a message to show inline,
 * not a transport failure. So the status is ignored and the body is the
 * contract.
 *
 * What is still worth guarding is the content type. The auth middleware can
 * answer a signed-out request with an HTML redirect, and `response.json()` on
 * that throws something unreadable; failing loudly with the status is clearer.
 */
async function postAction(body: FormData): Promise<ActionResponse> {
  const response = await fetch("/api/mfg/parts/actions", {
    method: "POST",
    body,
  });

  if (response.status === 401) {
    redirectToSignIn();
    throw new Error("Sign in with Hawk Suite to continue.");
  }
  const contentType = response.headers.get("content-type");
  if (!contentType?.includes("application/json")) {
    throw new Error(
      `Expected JSON from /api/mfg/parts/actions but got ${contentType ?? "no content-type"} (status ${response.status})`
    );
  }

  return (await response.json()) as ActionResponse;
}

/**
 * Unlike the others this rejects on failure: its caller drives an optimistic
 * board update and needs a rejected promise to roll back on.
 */
export async function moveCard(
  cardId: string,
  columnId: string,
  reason?: string
): Promise<ActionResponse> {
  const body = new FormData();
  body.append("action", "moveCard");
  body.append("cardId", cardId);
  body.append("columnId", columnId);
  if (reason) body.append("reason", reason);

  const result = await postAction(body);
  if (!result.success) {
    throw new ApiError(
      result.error || "Failed to move card",
      400,
      "/api/mfg/parts/actions",
      result.errorId
    );
  }
  return result;
}

export interface UpdatePartNumberInput {
  partId: string;
  partNumber: string;
  documentId: string;
  instanceType: string;
  instanceId: string;
  elementId: string;
}

export async function updatePartNumber(
  input: UpdatePartNumberInput,
  queryClient: QueryClient
): Promise<ActionResponse> {
  const body = new FormData();
  for (const [key, value] of Object.entries(input)) {
    body.append(key, value);
  }
  const result = await postAction(body);
  if (result.success) {
    // The server has already applied the confirmed number to its cached read,
    // so this asks Hawk Shop again without another Onshape call. A fetch in
    // flight may carry the old number; invalidating cancels it.
    await queryClient.invalidateQueries({
      queryKey: queryKeys.onshape.releasePanel(input),
    });
  }
  return result;
}
