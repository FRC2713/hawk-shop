/**
 * Build instructions: types and pure helpers shared by the server, the
 * browser and tests. Client-safe: no server-only imports, no three.js.
 */

/** One assembly at one released version. */
export type AssemblyRef = {
  documentId: string;
  versionId: string;
  elementId: string;
};

export type InstructionStatus =
  /** The server is exporting the assembly's 3D model from Onshape. */
  | "exporting"
  /** The model is ready; a browser has to take the pictures. */
  | "capturing"
  /** Claude is writing the step text. */
  | "writing"
  | "ready"
  | "failed";

export type StepPart = {
  key: string;
  name: string;
  partNumber: string | null;
  quantity: number;
  /** Onshape standard content: bolts, nuts, washers, bearings. */
  standard: boolean;
};

export type StepSubassembly = {
  stepKey: string;
  name: string;
  quantity: number;
};

export type StepMate = {
  name: string;
  /** Onshape mate type, e.g. FASTENED, REVOLUTE, SLIDER. */
  type: string;
  /** Instance names on each side of the mate, in this step's assembly. */
  between: string[];
};

/** What goes into one step, parsed from the assembly definition. */
export type StepContents = {
  parts: StepPart[];
  subassemblies: StepSubassembly[];
  mates: StepMate[];
};

const ID = "[0-9a-f]{24}";
const LINK = new RegExp(
  `/documents/(${ID})/([wvm])/(${ID})/e/(${ID})(?:[/?#]|$)`,
  "i"
);

/**
 * Read an Onshape assembly link, such as one copied from the browser's address
 * bar. Only versions are accepted: a version never changes, so its export and
 * pictures stay true and every Onshape read can be cached for good.
 */
export function parseAssemblyLink(
  text: string
): { ok: true; ref: AssemblyRef } | { ok: false; error: string } {
  const match = LINK.exec(text.trim());
  if (!match)
    return {
      ok: false,
      error:
        "Paste a link to an Onshape assembly, like https://cad.onshape.com/documents/…/v/…/e/…",
    };
  const [, documentId, kind, wvmId, elementId] = match;
  if (kind.toLowerCase() !== "v")
    return {
      ok: false,
      error:
        "That link is to a workspace. Open a released version of the document in Onshape (Versions and history), then copy its link.",
    };
  return {
    ok: true,
    ref: {
      documentId: documentId.toLowerCase(),
      versionId: wvmId.toLowerCase(),
      elementId: elementId.toLowerCase(),
    },
  };
}

/** The Onshape page for a set's assembly version. */
export function assemblyUrl(
  ref: AssemblyRef,
  origin = "https://cad.onshape.com"
): string {
  return `${origin}/documents/${ref.documentId}/v/${ref.versionId}/e/${ref.elementId}`;
}

/** "Bracket <2>" → "Bracket": Onshape numbers each instance of a part. */
export function stripInstanceSuffix(name: string): string {
  return name.replace(/\s*<\d+>\s*$/, "").trim() || name.trim();
}

/**
 * A comparable form of a glTF node or instance name. three.js rewrites node
 * names (spaces become underscores; `[]:./` are dropped) and may add a `_N`
 * suffix to keep them unique, so both sides are reduced the same way.
 */
export function nodeNameKey(name: string): string {
  return name
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[[\]:./<>]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

/** Candidate keys for a glTF node name: as is, and without a `_N` suffix. */
export function nodeNameKeys(name: string): string[] {
  const key = nodeNameKey(name);
  const bare = key.replace(/_\d+$/, "");
  return bare && bare !== key ? [key, bare] : [key];
}

export type Vec3 = [number, number, number];

/** How one child of an assembly comes apart in the exploded view. */
/** A mate from one child to a sibling. */
export type ExplodeLink = {
  /** The sibling's instance name. */
  to: string;
  /**
   * This child's mate connector Z axis in the model's Y-up world frame: the
   * line it slides along to come off the sibling. The viewer picks the sign
   * that moves it away. Null when the mate has no usable connector.
   */
  axis: Vec3 | null;
};

/** How one child of an assembly comes apart in the exploded view. The
 * viewer anchors the fixed child, or else the biggest, and slides the rest
 * off it along their mates, one after another down each chain. */
export type ExplodeChild = {
  /** Instance name, such as `Bolt <3>`. */
  name: string;
  links: ExplodeLink[];
  /** Fixed in Onshape, so it anchors its group. */
  fixed?: true;
  /** A sub-assembly, whose own parts may come apart too. */
  assembly?: true;
};

/** The children of one placed assembly: the top level, or one copy of a
 * sub-assembly, found by instance names from the top. */
export type ExplodeGroup = {
  path: string[];
  children: ExplodeChild[];
};

const FALLBACK_DIRECTIONS: Vec3[] = [
  [0, 1, 0],
  [1, 0, 0],
  [0, 0, 1],
  [0, -1, 0],
  [-1, 0, 0],
  [0, 0, -1],
];

/**
 * How far to move a child away from its parent in an exploded view.
 *
 * The child moves along the line from the parent's center through its own,
 * by its distance scaled by `amount` plus a share of the parent's size, so
 * parts near the middle still separate. A child centered on its parent has no
 * line to follow; it takes one of six axis directions by `index`, so siblings
 * in the middle fan out instead of stacking. `amount` 0 leaves it in place.
 */
export function explodeOffset(
  parentCenter: Vec3,
  childCenter: Vec3,
  parentSize: number,
  amount: number,
  index = 0
): Vec3 {
  if (amount <= 0 || !Number.isFinite(amount)) return [0, 0, 0];
  const delta: Vec3 = [
    childCenter[0] - parentCenter[0],
    childCenter[1] - parentCenter[1],
    childCenter[2] - parentCenter[2],
  ];
  const length = Math.hypot(...delta);
  const size = Number.isFinite(parentSize) && parentSize > 0 ? parentSize : 1;
  const unit: Vec3 =
    length > size * 1e-3
      ? [delta[0] / length, delta[1] / length, delta[2] / length]
      : FALLBACK_DIRECTIONS[
          ((index % FALLBACK_DIRECTIONS.length) + FALLBACK_DIRECTIONS.length) %
            FALLBACK_DIRECTIONS.length
        ];
  const push = size * 0.35 * amount;
  const spread = 1.2 * amount;
  return [
    delta[0] * spread + unit[0] * push,
    delta[1] * spread + unit[1] * push,
    delta[2] * spread + unit[2] * push,
  ];
}

/** Statuses during which the server is still working on a set. */
export function instructionStatusIsWorking(status: InstructionStatus): boolean {
  return status === "exporting" || status === "writing";
}

export const INSTRUCTION_STATUS_LABELS: Record<InstructionStatus, string> = {
  exporting: "Exporting the 3D model",
  capturing: "Taking pictures",
  writing: "Writing steps",
  ready: "Ready",
  failed: "Needs attention",
};
