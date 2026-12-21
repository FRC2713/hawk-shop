import "virtual:hawk-shop/server-only";

import { createHash } from "node:crypto";
import path from "node:path";
import { unzipSync } from "fflate";
import type {
  BtAssemblyDefinitionInfo,
  BtDocumentElementInfo,
  BtTranslationRequestInfo,
  BtbGltfExportParams,
} from "~/lib/onshapeApi/generated-wrapper";
import { NEVER_EXPIRES, cacheKey } from "~/lib/onshapeApi/cache";
import {
  onshapeOperation,
  onshapeRead,
  onshapeWrite,
} from "~/lib/onshapeApi/gateway";
import type { AssemblyRef } from "~/lib/instructions/shared";
import { fetchVersionFromOnshape } from "~/onshape_connector/utils/versionQuery.server";
import { readStoredFile, saveFile } from "~/server/storage/files";

/**
 * Every Onshape call build instructions make. All of them name a version,
 * which never changes, so reads are cached for good (`NEVER_EXPIRES`) and the
 * exported model is stored once per version and shared by every set made
 * from it. See docs/ONSHAPE.md#build-instructions.
 */

function versionPath(ref: AssemblyRef): string {
  return `d/${encodeURIComponent(ref.documentId)}/v/${encodeURIComponent(ref.versionId)}`;
}

/** A link that is not an assembly, or names one that is gone. Routes answer 400. */
export class AssemblyLinkError extends Error {}

/** The assembly tab's name, which also checks that the link is an assembly. */
export async function readAssemblyName(ref: AssemblyRef): Promise<string> {
  const elements = await onshapeRead<BtDocumentElementInfo[]>({
    label: "assembly",
    cache: {
      key: cacheKey(
        "assembly-element",
        ref.documentId,
        ref.versionId,
        ref.elementId
      ),
      ttlMs: NEVER_EXPIRES,
    },
    request: {
      path: `/v12/documents/${versionPath(ref)}/elements`,
      query: { elementId: ref.elementId },
    },
  });
  const element = (elements ?? []).find((item) => item.id === ref.elementId);
  if (!element)
    throw new AssemblyLinkError(
      "That tab isn't in this version of the document."
    );
  if (element.elementType !== "ASSEMBLY")
    throw new AssemblyLinkError(
      "That link opens a Part Studio or another tab. Open the assembly tab and copy its link."
    );
  return element.name?.trim() || "Assembly";
}

/** The assembly's instances, sub-assemblies, parts and mates. */
export function readAssemblyDefinition(
  ref: AssemblyRef
): Promise<BtAssemblyDefinitionInfo> {
  return onshapeRead<BtAssemblyDefinitionInfo>({
    label: "assembly",
    cache: {
      key: cacheKey("assembly", ref.documentId, ref.versionId, ref.elementId),
      ttlMs: NEVER_EXPIRES,
    },
    request: {
      path: `/v12/assemblies/${versionPath(ref)}/e/${encodeURIComponent(ref.elementId)}`,
      query: {
        includeMateFeatures: true,
        includeNonSolids: false,
        includeMateConnectors: false,
        excludeSuppressed: true,
      },
    },
  });
}

/** The version's name, or null when it can't be read. Shares the week-long
 * version cache with the connector and cards. */
export async function readVersionName(
  ref: AssemblyRef
): Promise<string | null> {
  try {
    const version = await fetchVersionFromOnshape(
      ref.documentId,
      ref.versionId
    );
    return version.name?.trim() || null;
  } catch {
    return null;
  }
}

/** Seconds to wait before each translation status check. Onshape asks for
 * backoff; each check is one API call, so there are at most ten. */
export const EXPORT_POLL_DELAYS_SECONDS = [2, 3, 5, 8, 13, 20, 30, 30, 30, 30];

const globalForExports = globalThis as unknown as {
  __instructionExports?: Map<string, Promise<string>>;
  __instructionSleep?: (ms: number) => Promise<void>;
};
const exportsInFlight = (globalForExports.__instructionExports ??= new Map());

function sleep(ms: number): Promise<void> {
  const override = globalForExports.__instructionSleep;
  return override
    ? override(ms)
    : new Promise((resolve) => setTimeout(resolve, ms));
}

/** Replace the poll wait (tests). Returns a function that restores it. */
export function useExportSleep(fn: (ms: number) => Promise<void>): () => void {
  const previous = globalForExports.__instructionSleep;
  globalForExports.__instructionSleep = fn;
  return () => {
    globalForExports.__instructionSleep = previous;
  };
}

/** Where a version's model files live under the uploads root. */
export function modelDirectory(ref: AssemblyRef): string {
  const hash = createHash("sha256")
    .update([ref.documentId, ref.versionId, ref.elementId].join("|"))
    .digest("hex")
    .slice(0, 24);
  return `instructions/models/${hash}`;
}

type Manifest = { entry: string };

async function storedModel(directory: string): Promise<string | null> {
  const manifest = await readStoredFile(`${directory}/manifest.json`);
  if (!manifest) return null;
  try {
    const { entry } = JSON.parse(manifest.toString("utf8")) as Manifest;
    return typeof entry === "string" ? `${directory}/${entry}` : null;
  } catch {
    return null;
  }
}

function startsWith(bytes: Uint8Array, text: string): boolean {
  return [...text].every((char, index) => bytes[index] === char.charCodeAt(0));
}

/** A zip entry's path, kept only when it stays inside the model directory. */
function safeEntryName(name: string): string | null {
  const normalized = path.posix.normalize(name.replace(/\\/g, "/"));
  if (
    !normalized ||
    normalized.startsWith("../") ||
    normalized === ".." ||
    normalized.startsWith("/") ||
    normalized.endsWith("/")
  )
    return null;
  return normalized;
}

/**
 * Store an export and return the entry file's storage path. Onshape doesn't
 * document the file it sends for an assembly, so all three forms are handled:
 * a binary `.glb`, a `.gltf` JSON, or a zip holding either (with any `.bin`
 * and textures beside it, kept at their relative paths).
 */
export async function storeModelFile(
  directory: string,
  bytes: Uint8Array
): Promise<string> {
  const files = new Map<string, Uint8Array>();
  let entry: string | undefined;
  if (startsWith(bytes, "PK\u0003\u0004")) {
    const unzipped = unzipSync(bytes);
    for (const [name, data] of Object.entries(unzipped)) {
      const safe = safeEntryName(name);
      if (safe) files.set(safe, data);
    }
    const names = [...files.keys()];
    entry =
      names.find((name) => name.toLowerCase().endsWith(".glb")) ??
      names.find((name) => name.toLowerCase().endsWith(".gltf"));
    if (!entry) throw new Error("Onshape's export had no glTF model in it.");
  } else if (startsWith(bytes, "glTF")) {
    entry = "model.glb";
    files.set(entry, bytes);
  } else if (
    new TextDecoder().decode(bytes.slice(0, 64)).trim().startsWith("{")
  ) {
    entry = "model.gltf";
    files.set(entry, bytes);
  } else {
    throw new Error("Onshape's export was not a glTF model.");
  }
  for (const [name, data] of files)
    if (!(await saveFile(`${directory}/${name}`, Buffer.from(data))))
      throw new Error("Couldn't save the exported model.");
  const manifest: Manifest = { entry };
  if (
    !(await saveFile(
      `${directory}/manifest.json`,
      Buffer.from(JSON.stringify(manifest))
    ))
  )
    throw new Error("Couldn't save the exported model.");
  return `${directory}/${entry}`;
}

async function exportFromOnshape(
  ref: AssemblyRef,
  directory: string
): Promise<string> {
  const assembly = `/v12/assemblies/${versionPath(ref)}/e/${encodeURIComponent(ref.elementId)}`;
  const body: BtbGltfExportParams = {
    storeInDocument: false,
    grouping: true,
    isYAxisUp: true,
    excludeHiddenEntities: true,
    notifyUser: false,
    triggerAutoDownload: false,
    meshParams: { resolution: "MEDIUM", unit: "METER" },
  };
  // One budget check for the whole export, so a ceiling crossed while it
  // runs doesn't strand a started translation.
  return onshapeOperation(async () => {
    let translation = await onshapeWrite<BtTranslationRequestInfo>({
      label: "assembly-export",
      request: { path: `${assembly}/export/gltf`, body },
    });
    if (!translation?.id) throw new Error("Onshape didn't start the export.");
    for (const seconds of EXPORT_POLL_DELAYS_SECONDS) {
      if (translation.requestState !== "ACTIVE") break;
      await sleep(seconds * 1000);
      translation = await onshapeRead<BtTranslationRequestInfo>({
        label: "assembly-export",
        singleFlight: false,
        request: {
          path: `/v12/translations/${encodeURIComponent(translation.id!)}`,
        },
      });
    }
    if (translation.requestState === "FAILED")
      throw new Error(
        `Onshape couldn't export the assembly${translation.failureReason ? `: ${translation.failureReason}` : "."}`
      );
    if (translation.requestState !== "DONE")
      throw new Error(
        "Onshape is taking too long to export this assembly. Try again later."
      );
    const fileId = translation.resultExternalDataIds?.[0];
    if (!fileId) throw new Error("Onshape's export finished without a file.");
    const file = await onshapeRead({
      label: "assembly-export",
      responseType: "binary",
      dedupKey: cacheKey("assembly-export-file", ref.documentId, fileId),
      request: {
        path: `/v12/documents/d/${encodeURIComponent(ref.documentId)}/externaldata/${encodeURIComponent(fileId)}`,
        headers: { Accept: "*/*" },
      },
    });
    return storeModelFile(directory, file.bytes);
  });
}

/**
 * The version's 3D model as a storage path, exporting it from Onshape only
 * the first time. Concurrent requests for one version share one export.
 */
export async function ensureAssemblyModel(ref: AssemblyRef): Promise<string> {
  const directory = modelDirectory(ref);
  const stored = await storedModel(directory);
  if (stored) return stored;
  const pending = exportsInFlight.get(directory);
  if (pending) return pending;
  const run = exportFromOnshape(ref, directory).finally(() =>
    exportsInFlight.delete(directory)
  );
  exportsInFlight.set(directory, run);
  return run;
}
