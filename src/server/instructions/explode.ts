import "virtual:hawk-shop/server-only";

import type {
  BtAssemblyDefinitionInfo,
  BtAssemblyFeatureInfo,
  BtAssemblyInstanceInfo,
} from "~/lib/onshapeApi/generated-wrapper";
import type {
  ExplodeChild,
  ExplodeGroup,
  ExplodeLink,
  Vec3,
} from "~/lib/instructions/shared";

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

/** Enough for any robot; beyond it the viewer falls back to fanning out. */
const MAX_GROUPS = 2000;

function definitionKey(item: Identified): string {
  return [
    item.documentId,
    item.elementId,
    item.fullConfiguration || item.configuration || "default",
  ].join("|");
}

function isVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

/**
 * Rotate a direction by an occurrence transform: 16 numbers, the rows of a
 * 4x4 object-to-world matrix, relative to the top-level assembly. Then turn
 * Onshape's Z-up into the exported model's Y-up.
 */
function worldAxis(transform: number[], local: Vec3): Vec3 | null {
  const [x, y, z] = local;
  const wx = transform[0] * x + transform[1] * y + transform[2] * z;
  const wy = transform[4] * x + transform[5] * y + transform[6] * z;
  const wz = transform[8] * x + transform[9] * y + transform[10] * z;
  const length = Math.hypot(wx, wy, wz);
  if (!Number.isFinite(length) || length < 1e-9) return null;
  const round = (n: number) => Math.round((n / length) * 1e6) / 1e6 || 0;
  return [round(wx), round(wz), round(-wy)];
}

type Edge = { other: string; axis: Vec3 | null };

/**
 * For every placed assembly, how its children are mated to each other, with
 * each mate connector's Z axis: the line a part slides along to come off the
 * part it is mated to. The viewer picks which part stays put, because only it
 * knows how big each one is.
 *
 * Onshape doesn't document mate feature data. With `includeMateFeatures=true`
 * each mate's `featureData.matedEntities[]` has `matedOccurrence` (an
 * instance-id path inside the assembly that owns the mate) and `matedCS` (the
 * connector's axes in that part's own coordinates), so it is read
 * defensively: anything missing just leaves that child without an axis.
 */
export function buildExplodePlan(
  definition: BtAssemblyDefinitionInfo
): ExplodeGroup[] {
  const root = definition.rootAssembly as
    (AssemblyLike & { occurrences?: unknown }) | undefined;
  if (!root) return [];

  const transforms = new Map<string, number[]>();
  const fixed = new Set<string>();
  if (Array.isArray(root.occurrences))
    for (const occurrence of root.occurrences as Array<{
      path?: unknown;
      transform?: unknown;
      fixed?: unknown;
    }>) {
      if (!Array.isArray(occurrence.path)) continue;
      const key = occurrence.path.join("/");
      if (
        Array.isArray(occurrence.transform) &&
        occurrence.transform.length >= 12 &&
        occurrence.transform.every((n) => typeof n === "number")
      )
        transforms.set(key, occurrence.transform as number[]);
      if (occurrence.fixed === true) fixed.add(key);
    }

  const subassemblies = new Map<string, AssemblyLike>();
  for (const sub of definition.subAssemblies ?? [])
    subassemblies.set(definitionKey(sub), sub);

  const groups: ExplodeGroup[] = [];

  const walk = (
    assembly: AssemblyLike,
    idPath: string[],
    namePath: string[],
    depth: number
  ) => {
    if (groups.length >= MAX_GROUPS || depth > 20) return;
    const instances = (assembly.instances ?? []).filter(
      (instance) =>
        !instance.suppressed &&
        instance.id &&
        (instance.type === "Part" || instance.type === "Assembly")
    );
    const nameById = new Map(
      instances.map((i) => [i.id!, i.name?.trim() || "Unnamed"])
    );
    const assemblies = new Set(
      instances.filter((i) => i.type === "Assembly").map((i) => i.id!)
    );

    const edges = new Map<string, Edge[]>();
    for (const feature of assembly.features ?? []) {
      if (feature.suppressed || feature.featureType !== "mate") continue;
      const entities = (feature.featureData as { matedEntities?: unknown })
        ?.matedEntities;
      if (!Array.isArray(entities) || entities.length < 2) continue;
      const sides = entities.slice(0, 2).map((entity) => {
        const occurrence = (entity as { matedOccurrence?: unknown })
          ?.matedOccurrence;
        if (
          !Array.isArray(occurrence) ||
          !occurrence.length ||
          !occurrence.every((id) => typeof id === "string")
        )
          return null;
        const child = occurrence[0] as string;
        if (!nameById.has(child)) return null;
        const zAxis = (entity as { matedCS?: { zAxis?: unknown } })?.matedCS
          ?.zAxis;
        const transform = transforms.get([...idPath, ...occurrence].join("/"));
        const axis =
          transform && isVec3(zAxis) ? worldAxis(transform, zAxis) : null;
        return { child, axis };
      });
      const [a, b] = sides;
      if (!a || !b || a.child === b.child) continue;
      edges.set(a.child, [
        ...(edges.get(a.child) ?? []),
        { other: b.child, axis: a.axis },
      ]);
      edges.set(b.child, [
        ...(edges.get(b.child) ?? []),
        { other: a.child, axis: b.axis },
      ]);
    }

    const children: ExplodeChild[] = [];
    for (const instance of instances) {
      const id = instance.id!;
      const own = edges.get(id);
      if (!own) continue;
      // One link per sibling, preferring a mate whose connector has an axis.
      const links = new Map<string, ExplodeLink>();
      for (const edge of own) {
        const to = nameById.get(edge.other)!;
        if (!links.get(to)?.axis) links.set(to, { to, axis: edge.axis });
      }
      const entry: ExplodeChild = {
        name: nameById.get(id)!,
        links: [...links.values()],
      };
      if (fixed.has([...idPath, id].join("/"))) entry.fixed = true;
      if (assemblies.has(id)) entry.assembly = true;
      children.push(entry);
    }
    if (children.some((entry) => entry.links.some((link) => link.axis)))
      groups.push({ path: namePath, children });

    for (const instance of instances) {
      if (instance.type !== "Assembly") continue;
      const sub = subassemblies.get(definitionKey(instance));
      if (sub)
        walk(
          sub,
          [...idPath, instance.id!],
          [...namePath, nameById.get(instance.id!)!],
          depth + 1
        );
    }
  };

  walk(root, [], [], 0);
  return groups;
}
