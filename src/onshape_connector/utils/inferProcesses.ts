/**
 * Which processes a part most likely needs, from its material, whether it is
 * sheet metal and, for metal solids, its thickness. Part names are never used:
 * they are free text and say nothing reliable about how a part is made. Pure:
 * no Onshape call, no database.
 *
 * A guess fills in the release panel, where one click releases the part, so
 * when the facts are missing nothing is guessed and the member picks.
 */

export type PartFacts = {
  material?: string;
  /** Onshape unfolds this part, so it was modelled as sheet metal. */
  hasFlatPattern?: boolean;
  /** Read only for parts that `needsThickness`. */
  thicknessInches?: number;
};

export type AvailableProcess = {
  id: string;
  name: string;
  /** Some equipment in the shop does this process. */
  hasMachine: boolean;
};

export type ProcessGuess = { processIds: string[]; reason: string };

/** Seeded processes by id. A team may have made its own under the same name. */
const NAMES = {
  "process-3d-printing": "3D Printing",
  "process-cnc-milling": "CNC Milling",
  "process-cnc-router": "CNC Router",
  "process-laser-co2": "CO2 Laser",
  "process-laser-cutting": "Laser Cutting",
  "process-laser-fiber": "Fiber Laser",
  "process-press-brake": "Press Brake",
  "process-waterjet": "Waterjet",
} as const;
type Known = keyof typeof NAMES;

/** One step of the work: the processes that could do it, best first. */
type Step = Known[];

const METAL_CUTTING: Step = [
  "process-laser-fiber",
  "process-laser-cutting",
  "process-waterjet",
];
const LIGHT_CUTTING: Step = ["process-laser-co2", "process-laser-cutting"];
const ROUTING: Step = ["process-cnc-router", "process-cnc-milling"];

type Family = "printed" | "acrylic" | "stock-plastic" | "wood" | "metal";

/** First match wins, so printable blends come before the plastics in them. */
const FAMILIES: [Family, RegExp][] = [
  ["printed", /\b(pla|petg|pctg|abs|asa|tpu|pa\d*|nylon|onyx)\b|3d print/],
  ["acrylic", /acrylic|pmma|plexiglas/],
  [
    "stock-plastic",
    /polycarbonate|lexan|hdpe|uhmw|polyethylene|delrin|acetal|\bpom\b/,
  ],
  ["wood", /plywood|\bmdf\b|birch|wood\b|\b(oak|pine|maple)\b/],
  [
    "metal",
    /alumin|\b(6061|7075|5052|2024)\b|steel|stainless|brass|bronze|copper|titanium|magnesium/,
  ],
  // Any other plastic: assume it is printed.
  ["printed", /plastic|polymer|resin|polypropylene|\b(pvc|pet|peek|pei)\b/],
];

/** "PC_ABS" and "PC-ABS" both become "pc abs". */
const words = (text = "") => text.replace(/[_-]+/g, " ").toLowerCase();

const familyOf = (material?: string) =>
  FAMILIES.find(([, pattern]) => pattern.test(words(material)))?.[0];

/** Only a metal solid's process depends on how thick it is. */
export const needsThickness = (part: PartFacts) =>
  !part.hasFlatPattern && familyOf(part.material) === "metal";

/**
 * Metal thinner than 3/16" is laser cut. The margin keeps a nominal 3/16" plate
 * with a chamfer or countersink on the router; the next gauge down is 0.179".
 */
const LASER_BELOW_INCHES = 3 / 16 - 0.004;

function guess(part: PartFacts): { steps: Step[]; reason: string } | null {
  const family = familyOf(part.material);

  if (part.hasFlatPattern) {
    const plastic =
      family === "stock-plastic" ||
      family === "printed" ||
      family === "acrylic";
    return {
      steps: [plastic ? ROUTING : METAL_CUTTING, ["process-press-brake"]],
      reason: "Sheet metal part",
    };
  }

  switch (family) {
    case "printed":
      return {
        steps: [["process-3d-printing"]],
        reason: `Made of ${part.material}`,
      };
    case "stock-plastic":
      return { steps: [ROUTING], reason: `Made of ${part.material}` };
    case "acrylic":
    case "wood":
      return { steps: [LIGHT_CUTTING], reason: `Made of ${part.material}` };
    // The rule names one process each way, so no stand-in is offered.
    case "metal":
      if (part.thicknessInches === undefined) return null;
      return part.thicknessInches < LASER_BELOW_INCHES
        ? {
            steps: [["process-laser-fiber"]],
            reason: 'Metal under 3/16" thick',
          }
        : {
            steps: [["process-cnc-router"]],
            reason: 'Metal 3/16" or thicker',
          };
    default:
      return null;
  }
}

/** The first candidate a machine can do, else the first the team has at all. */
function resolve(step: Step, available: AvailableProcess[]) {
  const found = step.flatMap(
    (id) =>
      available.find((process) => process.id === id) ??
      available.find(
        (process) =>
          process.name.trim().toLowerCase() === NAMES[id].toLowerCase()
      ) ??
      []
  );
  return found.find((process) => process.hasMachine) ?? found[0];
}

/**
 * Processes the designer named on the part. Any custom Onshape property counts
 * when its whole value is process names ("CNC Router" or "Fiber Laser, Press
 * Brake"), so the team can call the property what it likes. "Other" is ignored:
 * it is a plausible value of an unrelated list.
 */
export function namedProcesses(
  customProperties: Record<string, string> | undefined,
  available: AvailableProcess[]
): ProcessGuess | null {
  const byName = new Map(
    available
      .filter((process) => process.id !== "process-other")
      .map((process) => [process.name.trim().toLowerCase(), process.id])
  );
  for (const value of Object.values(customProperties ?? {})) {
    if (typeof value !== "string" || !value.trim()) continue;
    const ids = value
      .split(/[,;\n]/)
      .map((name) => byName.get(name.trim().toLowerCase()));
    if (ids.every((id) => id !== undefined))
      return { processIds: [...new Set(ids)], reason: "Set in Onshape" };
  }
  return null;
}

/** Null when nothing about the part settles it, or a step has no process. */
export function inferProcesses(
  part: PartFacts,
  available: AvailableProcess[]
): ProcessGuess | null {
  const guessed = guess(part);
  if (!guessed) return null;
  const processIds: string[] = [];
  for (const step of guessed.steps) {
    const process = resolve(step, available);
    if (!process) return null;
    processIds.push(process.id);
  }
  return { processIds, reason: guessed.reason };
}
