import "virtual:hawk-shop/server-only";

import { createHash } from "node:crypto";
import type {
  BtAssemblyDefinitionInfo,
  BtAssemblyFeatureInfo,
  BtAssemblyInstanceInfo,
  BtAssemblyPartInfo,
} from "~/lib/onshapeApi/generated-wrapper";
import {
  stripInstanceSuffix,
  type StepContents,
  type StepMate,
  type StepPart,
  type StepSubassembly,
} from "~/lib/instructions/shared";

/** One step: a distinct sub-assembly (or the top-level assembly, last). */
export type PlanStep = {
  stepKey: string;
  name: string;
  /** How many of this sub-assembly the whole assembly needs. */
  quantity: number;
  /** Instance names that place this sub-assembly, to find it in the 3D model. */
  nodeNames: string[];
  contents: StepContents;
};

export type PlanPart = StepPart & {
  /** Instance names of this part anywhere in the assembly. */
  nodeNames: string[];
};

export type InstructionPlan = {
  steps: PlanStep[];
  /** Every distinct part with its total quantity, standard content last. */
  parts: PlanPart[];
};

export const ROOT_STEP_KEY = "root";

type AssemblyLike = {
  instances?: BtAssemblyInstanceInfo[];
  features?: BtAssemblyFeatureInfo[];
};

type Identified = {
  documentId?: string;
  elementId?: string;
  configuration?: string;
  fullConfiguration?: string;
};

function shortKey(value: string): string {
  return createHash("sha1").update(value).digest("hex").slice(0, 12);
}

function configurationOf(item: Identified): string {
  return item.fullConfiguration || item.configuration || "default";
}

function definitionKey(item: Identified): string {
  return [item.documentId, item.elementId, configurationOf(item)].join("|");
}

function partKeyOf(item: Identified & { partId?: string }): string {
  return [
    item.documentId,
    item.elementId,
    item.partId,
    configurationOf(item),
  ].join("|");
}

function activeInstances(assembly: AssemblyLike): BtAssemblyInstanceInfo[] {
  return (assembly.instances ?? []).filter(
    (instance) =>
      !instance.suppressed &&
      instance.id &&
      (instance.type === "Part" || instance.type === "Assembly")
  );
}

/**
 * Mates read from the definition's features. The generated types only name
 * `featureData.name`; with `includeMateFeatures=true` Onshape also sends
 * `mateType` and `matedEntities[].matedOccurrence` (an instance-id path
 * relative to this assembly), so those are read defensively.
 */
function matesOf(
  assembly: AssemblyLike,
  namesById: Map<string, string>
): StepMate[] {
  const mates: StepMate[] = [];
  for (const feature of assembly.features ?? []) {
    if (feature.suppressed || feature.featureType !== "mate") continue;
    const data = (feature.featureData ?? {}) as {
      name?: unknown;
      mateType?: unknown;
      matedEntities?: unknown;
    };
    const between: string[] = [];
    if (Array.isArray(data.matedEntities))
      for (const entity of data.matedEntities) {
        const path = (entity as { matedOccurrence?: unknown })?.matedOccurrence;
        const first = Array.isArray(path) ? path[0] : undefined;
        const name = typeof first === "string" ? namesById.get(first) : null;
        if (name && !between.includes(name)) between.push(name);
      }
    mates.push({
      name: typeof data.name === "string" ? data.name : "Mate",
      type: typeof data.mateType === "string" ? data.mateType : "UNKNOWN",
      between,
    });
  }
  return mates;
}

/**
 * Turn an assembly definition into one step per distinct sub-assembly,
 * innermost first, then the top-level assembly as the final step.
 *
 * Identical sub-assemblies (same document, element and configuration) share
 * one step with a quantity, so four identical swerve modules are one "build
 * 4" step. Quantities multiply down the tree. A sub-assembly the definition
 * does not describe is listed as a part of its parent.
 */
export function buildInstructionPlan(
  definition: BtAssemblyDefinitionInfo,
  rootName: string
): InstructionPlan {
  const root = definition.rootAssembly;
  if (!root) throw new Error("Onshape returned an assembly with no contents.");

  const subassemblies = new Map<string, AssemblyLike>();
  for (const sub of definition.subAssemblies ?? [])
    subassemblies.set(definitionKey(sub), sub);
  const partInfo = new Map<string, BtAssemblyPartInfo>();
  for (const part of definition.parts ?? [])
    partInfo.set(partKeyOf(part), part);

  type Draft = {
    stepKey: string;
    name: string;
    nodeNames: string[];
    contents: StepContents;
    /** Child definition keys with how many each build of this one needs. */
    children: Map<string, number>;
  };
  const drafts = new Map<string, Draft>();
  const order: string[] = [];
  const visiting = new Set<string>();
  const instanceNamesByDefinition = new Map<string, string[]>();
  const partNodeNames = new Map<string, string[]>();

  const visit = (key: string, assembly: AssemblyLike, name: string) => {
    if (drafts.has(key) || visiting.has(key)) return;
    visiting.add(key);
    const instances = activeInstances(assembly);
    const namesById = new Map(
      instances.map((instance) => [
        instance.id!,
        instance.name?.trim() || "Unnamed",
      ])
    );
    const parts = new Map<string, StepPart>();
    const subs = new Map<string, StepSubassembly>();
    const children = new Map<string, number>();

    for (const instance of instances) {
      const instanceName = instance.name?.trim() || "Unnamed";
      const childKey = definitionKey(instance);
      const child =
        instance.type === "Assembly" ? subassemblies.get(childKey) : undefined;
      if (child) {
        const stepKey = shortKey(childKey);
        const entry = subs.get(childKey) ?? {
          stepKey,
          name: stripInstanceSuffix(instanceName),
          quantity: 0,
        };
        entry.quantity += 1;
        subs.set(childKey, entry);
        children.set(childKey, (children.get(childKey) ?? 0) + 1);
        const names = instanceNamesByDefinition.get(childKey) ?? [];
        if (!names.includes(instanceName)) names.push(instanceName);
        instanceNamesByDefinition.set(childKey, names);
        visit(childKey, child, stripInstanceSuffix(instanceName));
        continue;
      }
      const partKey =
        instance.type === "Part" ? partKeyOf(instance) : `assembly|${childKey}`;
      const info = partInfo.get(partKey);
      const entry = parts.get(partKey) ?? {
        key: shortKey(partKey),
        name: stripInstanceSuffix(instanceName),
        partNumber: instance.partNumber || info?.partNumber || null,
        quantity: 0,
        standard: Boolean(
          instance.isStandardContent || info?.isStandardContent
        ),
      };
      entry.quantity += 1;
      parts.set(partKey, entry);
      const names = partNodeNames.get(entry.key) ?? [];
      if (!names.includes(instanceName)) names.push(instanceName);
      partNodeNames.set(entry.key, names);
    }

    drafts.set(key, {
      stepKey: key === ROOT_STEP_KEY ? ROOT_STEP_KEY : shortKey(key),
      name,
      nodeNames: [],
      contents: {
        parts: [...parts.values()],
        subassemblies: [...subs.values()],
        mates: matesOf(assembly, namesById),
      },
      children,
    });
    visiting.delete(key);
    // Post-order: every sub-assembly is listed before the one it goes into.
    order.push(key);
  };

  visit(ROOT_STEP_KEY, root, rootName);

  // Builds needed of each definition, parents before children.
  const builds = new Map<string, number>([[ROOT_STEP_KEY, 1]]);
  for (const key of [...order].reverse()) {
    const count = builds.get(key) ?? 0;
    for (const [child, each] of drafts.get(key)!.children)
      builds.set(child, (builds.get(child) ?? 0) + count * each);
  }

  const steps: PlanStep[] = order.map((key) => {
    const draft = drafts.get(key)!;
    return {
      stepKey: draft.stepKey,
      name: key === ROOT_STEP_KEY ? rootName : draft.name,
      quantity: builds.get(key) ?? 1,
      nodeNames:
        key === ROOT_STEP_KEY ? [] : (instanceNamesByDefinition.get(key) ?? []),
      contents: draft.contents,
    };
  });

  const totals = new Map<string, PlanPart>();
  for (const step of steps)
    for (const part of step.contents.parts) {
      const total = totals.get(part.key) ?? {
        ...part,
        quantity: 0,
        nodeNames: partNodeNames.get(part.key) ?? [],
      };
      total.quantity += part.quantity * step.quantity;
      totals.set(part.key, total);
    }
  const parts = [...totals.values()].sort(
    (a, b) =>
      Number(a.standard) - Number(b.standard) ||
      a.name.localeCompare(b.name, undefined, { numeric: true })
  );
  return { steps, parts };
}
