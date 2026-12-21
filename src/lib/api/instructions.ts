import { queryOptions } from "@tanstack/react-query";
import type {
  InstructionPart,
  InstructionSetDetail,
  InstructionSetSummary,
  InstructionStep,
  InstructionTemplate,
} from "~/server/instructions/repository";
import { instructionStatusIsWorking } from "~/lib/instructions/shared";
import { apiFetch } from "./client";
import { queryKeys } from "./keys";

export type {
  InstructionPart,
  InstructionSetDetail,
  InstructionSetSummary,
  InstructionStep,
  InstructionTemplate,
};

/** While the server works on a set, check on it this often. */
const WORKING_REFETCH_MS = 3000;

export function instructionSetsQuery() {
  return queryOptions({
    queryKey: queryKeys.instructions.all(),
    queryFn: () =>
      apiFetch<{ sets: InstructionSetSummary[]; writer_available: boolean }>(
        "/api/instructions",
        { fallbackError: "Failed to fetch instructions" }
      ),
    refetchInterval: (query) =>
      query.state.data?.sets.some((set) =>
        instructionStatusIsWorking(set.status)
      )
        ? WORKING_REFETCH_MS
        : false,
  });
}

export function instructionSetQuery(id: string) {
  return queryOptions({
    queryKey: queryKeys.instructions.detail(id),
    queryFn: async () => {
      const { set } = await apiFetch<{ set: InstructionSetDetail }>(
        `/api/instructions/${encodeURIComponent(id)}`,
        { fallbackError: "Failed to fetch these instructions" }
      );
      return set;
    },
    refetchInterval: (query) =>
      query.state.data && instructionStatusIsWorking(query.state.data.status)
        ? WORKING_REFETCH_MS
        : false,
  });
}

export function instructionTemplateQuery() {
  return queryOptions({
    queryKey: queryKeys.instructions.template(),
    queryFn: async () => {
      const { template } = await apiFetch<{ template: InstructionTemplate }>(
        "/api/instructions/template",
        { fallbackError: "Failed to fetch the template" }
      );
      return template;
    },
  });
}

export async function createInstructionSet(input: {
  link: string;
  title?: string;
  project_id?: string | null;
}): Promise<InstructionSetDetail> {
  const { set } = await apiFetch<{ set: InstructionSetDetail }>(
    "/api/instructions",
    {
      method: "POST",
      json: input,
      fallbackError: "Failed to create instructions",
    }
  );
  return set;
}

export async function updateInstructionSet(
  id: string,
  changes: {
    title?: string;
    project_id?: string | null;
    before_you_start?: string;
  }
): Promise<InstructionSetDetail> {
  const { set } = await apiFetch<{ set: InstructionSetDetail }>(
    `/api/instructions/${encodeURIComponent(id)}`,
    { method: "PATCH", json: changes, fallbackError: "Failed to save" }
  );
  return set;
}

export async function deleteInstructionSet(id: string): Promise<void> {
  await apiFetch(`/api/instructions/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallbackError: "Failed to delete",
  });
}

export async function updateStepAdditions(
  id: string,
  stepKey: string,
  additions: string
): Promise<InstructionStep> {
  const { step } = await apiFetch<{ step: InstructionStep }>(
    `/api/instructions/${encodeURIComponent(id)}/steps/${encodeURIComponent(stepKey)}`,
    {
      method: "PATCH",
      json: { additions },
      fallbackError: "Failed to save the step",
    }
  );
  return step;
}

export async function uploadInstructionImage(
  id: string,
  kind: "overview" | "step" | "part",
  key: string,
  png: Blob
): Promise<string> {
  const form = new FormData();
  form.set("kind", kind);
  form.set("key", key);
  form.set("file", png, `${kind}.png`);
  const { url } = await apiFetch<{ url: string }>(
    `/api/instructions/${encodeURIComponent(id)}/images`,
    { method: "POST", body: form, fallbackError: "Failed to save a picture" }
  );
  return url;
}

export async function finishInstructionCapture(
  id: string
): Promise<InstructionSetDetail> {
  const { set } = await apiFetch<{ set: InstructionSetDetail }>(
    `/api/instructions/${encodeURIComponent(id)}/capture`,
    { method: "POST", fallbackError: "Failed to finish the pictures" }
  );
  return set;
}

export async function regenerateInstructionSet(
  id: string,
  options: { pictures?: boolean } = {}
): Promise<InstructionSetDetail> {
  const { set } = await apiFetch<{ set: InstructionSetDetail }>(
    `/api/instructions/${encodeURIComponent(id)}/regenerate`,
    { method: "POST", json: options, fallbackError: "Failed to regenerate" }
  );
  return set;
}

export async function updateInstructionTemplate(changes: {
  before_you_start?: string;
  step_additions?: string;
}): Promise<InstructionTemplate> {
  const { template } = await apiFetch<{ template: InstructionTemplate }>(
    "/api/instructions/template",
    {
      method: "PUT",
      json: changes,
      fallbackError: "Failed to save the template",
    }
  );
  return template;
}
