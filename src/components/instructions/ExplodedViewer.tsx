import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Loader2, RotateCcw } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
  explodeOffset,
  nodeNameKey,
  nodeNameKeys,
  type ExplodeGroup,
  type Vec3,
} from "~/lib/instructions/shared";

/** What a picture shows. */
export type CaptureRequest =
  /** The whole assembly, exploded. */
  | { mode: "overview" }
  /** One sub-assembly exploded, the rest faded. An empty list shows the
   * whole assembly exploded less, for the final step. */
  | { mode: "step"; nodeNames: string[] }
  /** One part on its own. */
  | { mode: "part"; nodeNames: string[] };

export type ExplodedViewerHandle = {
  /** A PNG of the request, or null when its nodes aren't in the model. */
  capture: (request: CaptureRequest) => Promise<Blob | null>;
};

type ViewerState =
  | { kind: "loading"; progress: number | null }
  | { kind: "ready" }
  | { kind: "failed"; message: string };

const VIEW_DIRECTION = new THREE.Vector3(1, 0.75, 1.15).normalize();
const FADED = new THREE.MeshStandardMaterial({
  color: 0x9a9a9a,
  transparent: true,
  opacity: 0.12,
  depthWrite: false,
});

type Move = {
  node: THREE.Object3D;
  base: THREE.Vector3;
  /** Parent-frame offset at full explode. */
  offset: THREE.Vector3;
  /** Draw a dashed line along its path (mate-axis moves). */
  trace: boolean;
  /** The middle of the node, in its own frame, where the line ends. */
  localCenter: THREE.Vector3;
};

type Scene3D = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  model: THREE.Object3D;
  /** Exact names first, then three.js's rewritten names without suffixes. */
  byName: Map<string, THREE.Object3D[]>;
  traces: THREE.LineSegments;
  render: () => void;
  setExplode: (amount: number) => void;
};

function toVec3(vector: THREE.Vector3): Vec3 {
  return [vector.x, vector.y, vector.z];
}

function boundsOf(objects: THREE.Object3D[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const object of objects) box.expandByObject(object);
  return box;
}

function frame(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls | null,
  box: THREE.Box3
) {
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-4);
  const fov = THREE.MathUtils.degToRad(camera.fov);
  const distance =
    (radius / Math.sin(Math.min(fov, fov * camera.aspect) / 2)) * 1.05;
  camera.position.copy(center).addScaledVector(VIEW_DIRECTION, distance);
  camera.near = distance / 100;
  camera.far = distance * 100;
  camera.updateProjectionMatrix();
  camera.lookAt(center);
  if (controls) {
    controls.target.copy(center);
    controls.update();
  }
}

/**
 * Precompute how far each node moves at full explode, in its parent's frame.
 *
 * With mate axes from the server, each mated part slides off the part it is
 * joined to along the mate connector's axis, far enough to clear it, and a
 * part stacked on that one (a bolt on a washer) goes out further still. Every
 * other group of nodes fans out from its middle, as before. A part made of
 * several meshes stays in one piece. Offsets are linear in the amount, so the
 * slider just scales them, and each axis move gets a dashed line along its path.
 */
export function prepareExplode(model: THREE.Object3D, groups: ExplodeGroup[]) {
  model.updateWorldMatrix(true, true);
  const moves: Move[] = [];
  const handled = new Set<THREE.Object3D>();
  const blocked = new Set<THREE.Object3D>();

  for (const group of groups) {
    const assembly = findPath(model, group.path);
    if (!assembly) continue;
    const groupBox = boundsOf([assembly]);
    if (groupBox.isEmpty()) continue;
    const groupCenter = groupBox.getCenter(new THREE.Vector3());
    const diagonal = groupBox.getSize(new THREE.Vector3()).length();
    const nodes = new Map<string, THREE.Object3D>();
    for (const child of group.children) {
      const node = findDescendant(assembly, child.name);
      if (node && !handled.has(node)) nodes.set(child.name, node);
    }
    const ordered = chainGroup(group, nodes);
    const worldOffsets = new Map<string, THREE.Vector3>();
    const byName = new Map(ordered.map((child) => [child.name, child]));
    const offsetOf = (name: string, depth = 0): THREE.Vector3 => {
      const known = worldOffsets.get(name);
      if (known) return known;
      const child = byName.get(name);
      const node = nodes.get(name);
      let offset = new THREE.Vector3();
      if (child?.from && node && depth < 64) {
        const base = offsetOf(child.from, depth + 1).clone();
        const from = nodes.get(child.from);
        offset = base;
        if (child.axis && from) {
          const box = boundsOf([node]);
          const fromBox = boundsOf([from]);
          const center = box.getCenter(new THREE.Vector3());
          const fromCenter = fromBox.getCenter(new THREE.Vector3());
          const axis = new THREE.Vector3(...child.axis).normalize();
          // Away from the part that stays put, then from the one it slides
          // off, then from the middle. A bolt's middle can sit below its
          // washer, but the bolt still comes out the side it went in.
          const anchor = nodes.get(child.anchor);
          const tiny = diagonal * 1e-4;
          let along = 0;
          for (const reference of [
            anchor ? boundsOf([anchor]).getCenter(new THREE.Vector3()) : null,
            fromCenter,
            groupCenter,
          ]) {
            if (!reference) continue;
            along = axis.dot(center.clone().sub(reference));
            if (Math.abs(along) >= tiny) break;
          }
          if (along < 0) axis.negate();
          const overlap =
            (extentAlong(box, axis) + extentAlong(fromBox, axis)) / 2 -
            Math.abs(axis.dot(center.clone().sub(fromCenter)));
          const gap =
            Math.max(overlap, 0) +
            extentAlong(box, axis) * 0.5 +
            diagonal * 0.04;
          offset = base.addScaledVector(axis, gap);
        }
      }
      worldOffsets.set(name, offset);
      return offset;
    };
    for (const child of ordered) {
      const node = nodes.get(child.name);
      if (!node || !node.parent) continue;
      handled.add(node);
      if (!child.assembly) node.traverse((inside) => blocked.add(inside));
      const offset = offsetOf(child.name);
      if (offset.lengthSq() === 0) continue;
      moves.push(toLocalMove(node, offset, Boolean(child.axis)));
    }
  }

  model.traverse((parent) => {
    if (blocked.has(parent)) return;
    const children = parent.children.filter((child) => child.visible);
    if (children.length < 2) return;
    const parentBox = boundsOf([parent]);
    if (parentBox.isEmpty()) return;
    const parentCenter = parentBox.getCenter(new THREE.Vector3());
    const parentSize = parentBox.getSize(new THREE.Vector3()).length();
    children.forEach((child, index) => {
      if (handled.has(child)) return;
      const childBox = boundsOf([child]);
      if (childBox.isEmpty()) return;
      const offset = new THREE.Vector3(
        ...explodeOffset(
          toVec3(parentCenter),
          toVec3(childBox.getCenter(new THREE.Vector3())),
          parentSize,
          1,
          index
        )
      );
      moves.push(toLocalMove(child, offset, false));
    });
  });

  const traced = moves.filter((move) => move.trace);
  const positions = new Float32Array(traced.length * 6);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const modelSize = boundsOf([model]).getSize(new THREE.Vector3()).length();
  const traces = new THREE.LineSegments(
    geometry,
    new THREE.LineDashedMaterial({
      color: 0x55595f,
      dashSize: modelSize * 0.008,
      gapSize: modelSize * 0.006,
    })
  );
  traces.frustumCulled = false;
  traces.visible = false;

  const apply = (amount: number) => {
    for (const { node, base, offset } of moves)
      node.position.copy(base).addScaledVector(offset, amount);
    model.updateWorldMatrix(true, true);
    const origin = new THREE.Vector3();
    traced.forEach(({ node, base, localCenter }, index) => {
      const end = node.localToWorld(localCenter.clone());
      const parent = node.parent!;
      const travel = parent
        .localToWorld(node.position.clone())
        .sub(parent.localToWorld(origin.copy(base)));
      const start = end.clone().sub(travel);
      positions.set([...start.toArray(), ...end.toArray()], index * 6);
    });
    geometry.attributes.position.needsUpdate = true;
    geometry.computeBoundingSphere();
    traces.computeLineDistances();
    traces.visible = amount > 0.01 && traced.length > 0;
  };
  return { apply, traces };
}

type Chained = {
  /** The part that stays put in this chain. */
  anchor: string;
  name: string;
  /** The axis it slides along to come off `from`. */
  axis: Vec3 | null;
  from: string | null;
  assembly?: true;
};

/**
 * Pick what stays put and what slides off what. In each set of mated
 * children the part fixed in Onshape stays put, or else the biggest one, and
 * the rest come off it one after another down each chain of mates, so a
 * bolt through a washer comes out after the washer.
 */
function chainGroup(
  group: ExplodeGroup,
  nodes: Map<string, THREE.Object3D>
): Chained[] {
  const children = new Map(group.children.map((child) => [child.name, child]));
  const size = (name: string) => {
    const node = nodes.get(name);
    return node
      ? boundsOf([node]).getSize(new THREE.Vector3()).length() || 0
      : 0;
  };
  const anchors = [...group.children].sort(
    (a, b) =>
      Number(Boolean(b.fixed)) - Number(Boolean(a.fixed)) ||
      size(b.name) - size(a.name)
  );
  const placed = new Map<string, Chained>();
  // Grow outward from the parts already placed. Mates with an axis go
  // first, so a bolt slides off the washer it passes through rather than
  // following some other part it is only loosely mated to.
  const grow = (start: string[], withoutAxis: boolean) => {
    const queue = [...start];
    while (queue.length) {
      const current = queue.shift()!;
      for (const link of children.get(current)?.links ?? []) {
        const next = children.get(link.to);
        if (!next || placed.has(next.name)) continue;
        // The moving part's own connector gives its axis.
        const own = next.links.find((back) => back.to === current);
        const axis = own?.axis ?? link.axis;
        if (!axis && !withoutAxis) continue;
        placed.set(next.name, {
          name: next.name,
          axis,
          from: current,
          anchor: placed.get(current)!.anchor,
          assembly: next.assembly,
        });
        start.push(next.name);
        queue.push(next.name);
      }
    }
  };
  for (const anchor of anchors) {
    if (placed.has(anchor.name)) continue;
    placed.set(anchor.name, {
      name: anchor.name,
      axis: null,
      from: null,
      anchor: anchor.name,
      assembly: anchor.assembly,
    });
    const component = [anchor.name];
    grow(component, false);
    grow(component, true);
  }
  return [...placed.values()];
}

/** A world offset turned into one in the node's parent frame. */
function toLocalMove(
  node: THREE.Object3D,
  worldOffset: THREE.Vector3,
  trace: boolean
): Move {
  const parent = node.parent!;
  const at = node.getWorldPosition(new THREE.Vector3());
  const from = parent.worldToLocal(at.clone());
  const to = parent.worldToLocal(at.clone().add(worldOffset));
  const center = boundsOf([node]).getCenter(new THREE.Vector3());
  return {
    node,
    base: node.position.clone(),
    offset: to.sub(from),
    trace,
    localCenter: node.worldToLocal(center),
  };
}

/** How long a box is along a unit axis. */
function extentAlong(box: THREE.Box3, axis: THREE.Vector3): number {
  const size = box.getSize(new THREE.Vector3());
  return (
    Math.abs(axis.x) * size.x +
    Math.abs(axis.y) * size.y +
    Math.abs(axis.z) * size.z
  );
}

/** Whether a node is the instance with this name. */
function namedAs(object: THREE.Object3D, name: string): boolean {
  const original =
    typeof object.userData.name === "string" ? object.userData.name : null;
  if (original && original.trim() === name.trim()) return true;
  const key = nodeNameKey(name);
  return Boolean(key) && nodeNameKey(original ?? object.name) === key;
}

/** The outermost node below `root` placing the instance with this name. */
function findDescendant(
  root: THREE.Object3D,
  name: string
): THREE.Object3D | null {
  const queue = [...root.children];
  while (queue.length) {
    const object = queue.shift()!;
    if (namedAs(object, name)) return object;
    queue.push(...object.children);
  }
  return null;
}

/** Walk instance names down from the top of the model. */
function findPath(
  model: THREE.Object3D,
  path: string[]
): THREE.Object3D | null {
  let node: THREE.Object3D | null = model;
  for (const name of path) {
    node = findDescendant(node, name);
    if (!node) return null;
  }
  return node;
}

const OUTLINE = new THREE.LineBasicMaterial({ color: 0x1f2328 });
/** Above this many triangles, outlines would take too long to work out. */
const OUTLINE_TRIANGLE_LIMIT = 1_500_000;

/** Dark edges on every mesh, so the model reads like a drawing. */
function addOutlines(model: THREE.Object3D) {
  const meshes: THREE.Mesh[] = [];
  let triangles = 0;
  model.traverse((object) => {
    if (
      object instanceof THREE.Mesh &&
      !(object instanceof THREE.InstancedMesh)
    ) {
      meshes.push(object);
      const geometry = object.geometry as THREE.BufferGeometry;
      triangles +=
        (geometry.index?.count ?? geometry.attributes.position?.count ?? 0) / 3;
    }
  });
  if (triangles > OUTLINE_TRIANGLE_LIMIT) return;
  for (const mesh of meshes) {
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(mesh.geometry, 35),
      OUTLINE
    );
    edges.userData.outline = true;
    edges.raycast = () => {};
    mesh.add(edges);
  }
}

function indexNames(model: THREE.Object3D): Map<string, THREE.Object3D[]> {
  const byName = new Map<string, THREE.Object3D[]>();
  const add = (key: string, object: THREE.Object3D) => {
    if (!key) return;
    const list = byName.get(key) ?? [];
    if (!list.includes(object)) list.push(object);
    byName.set(key, list);
  };
  model.traverse((object) => {
    const original =
      typeof object.userData.name === "string" ? object.userData.name : null;
    if (original) add(`exact:${original.trim()}`, object);
    for (const key of nodeNameKeys(original ?? object.name)) add(key, object);
  });
  return byName;
}

/** The first node that places one of these instances, outermost match first. */
function findNode(
  byName: Map<string, THREE.Object3D[]>,
  names: string[]
): THREE.Object3D | null {
  for (const lookup of [
    (name: string) => `exact:${name.trim()}`,
    (name: string) => nodeNameKey(name),
  ])
    for (const name of names) {
      const found = byName.get(lookup(name));
      if (found?.length) return found[0];
    }
  return null;
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

/** Explode amount used for pictures, so every set's pictures look alike. */
const CAPTURE_EXPLODE = 0.6;

/**
 * The assembly's 3D model with an explode slider. Rotate by dragging, zoom
 * with Ctrl and the wheel or a pinch; the plain wheel scrolls the page. The
 * parent takes pictures through the ref.
 */
export const ExplodedViewer = forwardRef<
  ExplodedViewerHandle,
  {
    modelUrl: string;
    /** Mate axes from the server; null fans everything out instead. */
    explode?: ExplodeGroup[] | null;
    onReady?: () => void;
  }
>(function ExplodedViewer({ modelUrl, explode: explodePlan, onReady }, ref) {
  const container = useRef<HTMLDivElement>(null);
  const scene3d = useRef<Scene3D | null>(null);
  const [state, setState] = useState<ViewerState>({
    kind: "loading",
    progress: null,
  });
  const [explode, setExplode] = useState(0.4);
  const explodeRef = useRef(explode);
  explodeRef.current = explode;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  // Read once per model load; the set refetches while it works.
  const planRef = useRef(explodePlan);
  planRef.current = explodePlan;

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    let disposed = false;
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);
    renderer.domElement.className = "block h-full w-full touch-none";
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2.4));
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000);
    const light = new THREE.DirectionalLight(0xffffff, 1.6);
    light.position.set(1, 2, 3);
    camera.add(light);
    scene.add(camera);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    const render = () => renderer.render(scene, camera);
    controls.addEventListener("change", render);
    const resize = () => {
      const { clientWidth, clientHeight } = host;
      if (!clientWidth || !clientHeight) return;
      renderer.setSize(clientWidth, clientHeight, false);
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
      render();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();
    // Let the plain wheel scroll the page; Ctrl or a pinch zooms the model.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) event.stopPropagation();
    };
    host.addEventListener("wheel", wheel, { capture: true });

    new GLTFLoader().load(
      modelUrl,
      (gltf) => {
        if (disposed) return;
        const model = gltf.scene;
        scene.add(model);
        const byName = indexNames(model);
        const { apply: setExplode, traces } = prepareExplode(
          model,
          planRef.current ?? []
        );
        scene.add(traces);
        addOutlines(model);
        setExplode(explodeRef.current);
        frame(camera, controls, boundsOf([model]));
        scene3d.current = {
          renderer,
          scene,
          camera,
          controls,
          model,
          byName,
          traces,
          render,
          setExplode,
        };
        render();
        setState({ kind: "ready" });
        onReadyRef.current?.();
      },
      (event) => {
        if (!disposed && event.lengthComputable)
          setState({ kind: "loading", progress: event.loaded / event.total });
      },
      (error) => {
        if (disposed) return;
        console.error("[INSTRUCTIONS] Model failed to load", error);
        setState({
          kind: "failed",
          message: "The 3D model couldn't be shown in this browser.",
        });
      }
    );

    return () => {
      disposed = true;
      observer.disconnect();
      host.removeEventListener("wheel", wheel, { capture: true });
      controls.dispose();
      scene.traverse((object) => {
        if (
          object instanceof THREE.Mesh ||
          object instanceof THREE.LineSegments
        ) {
          object.geometry.dispose();
          for (const material of [object.material].flat())
            if (material !== OUTLINE) material.dispose();
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
      scene3d.current = null;
    };
  }, [modelUrl]);

  useEffect(() => {
    const current = scene3d.current;
    if (!current) return;
    current.setExplode(explode);
    current.render();
  }, [explode, state.kind]);

  useImperativeHandle(
    ref,
    () => ({
      async capture(request) {
        const current = scene3d.current;
        if (!current) return null;
        const { renderer, scene, model, byName, traces } = current;
        const target =
          request.mode === "overview" ||
          (request.mode === "step" && !request.nodeNames.length)
            ? model
            : findNode(byName, request.nodeNames);
        if (!target) return null;

        const amount =
          request.mode === "part"
            ? 0
            : request.mode === "step" && !request.nodeNames.length
              ? CAPTURE_EXPLODE / 2
              : CAPTURE_EXPLODE;
        current.setExplode(amount);
        const restore: Array<() => void> = [];
        if (request.mode === "part") {
          const tracesShown = traces.visible;
          traces.visible = false;
          restore.push(() => (traces.visible = tracesShown));
          // Hide everything that isn't the part or on its path to the root.
          const keep = new Set<THREE.Object3D>();
          target.traverse((object) => keep.add(object));
          target.traverseAncestors((object) => keep.add(object));
          model.traverse((object) => {
            if (!keep.has(object) && object.visible) {
              object.visible = false;
              restore.push(() => (object.visible = true));
            }
          });
        } else if (target !== model) {
          const inside = new Set<THREE.Object3D>();
          target.traverse((object) => inside.add(object));
          model.traverse((object) => {
            if (object instanceof THREE.Mesh && !inside.has(object)) {
              const original = object.material;
              object.material = FADED;
              restore.push(() => (object.material = original));
            } else if (
              object.userData.outline &&
              !inside.has(object) &&
              object.visible
            ) {
              object.visible = false;
              restore.push(() => (object.visible = true));
            }
          });
        }

        const size = request.mode === "part" ? [320, 320] : [960, 720];
        const camera = new THREE.PerspectiveCamera(35, size[0] / size[1]);
        camera.add(current.camera.children[0].clone());
        scene.add(camera);
        frame(camera, null, boundsOf([target]));
        const previous = renderer.getSize(new THREE.Vector2());
        const pixelRatio = renderer.getPixelRatio();
        renderer.setPixelRatio(1);
        renderer.setSize(size[0], size[1], false);
        renderer.render(scene, camera);
        const blob = await canvasBlob(renderer.domElement);

        scene.remove(camera);
        for (const undo of restore) undo();
        renderer.setPixelRatio(pixelRatio);
        renderer.setSize(previous.x, previous.y, false);
        current.setExplode(explodeRef.current);
        current.render();
        return blob;
      },
    }),
    []
  );

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={container}
        className="bg-muted relative h-[320px] overflow-hidden rounded-lg border sm:h-[520px]"
        aria-label="3D model of the assembly. Drag to rotate, hold Ctrl and scroll or pinch to zoom."
        role="img"
      >
        {state.kind !== "ready" && (
          <div className="text-muted-foreground absolute inset-0 flex items-center justify-center gap-2 text-sm">
            {state.kind === "loading" ? (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                Loading the 3D model
                {state.progress !== null &&
                  ` (${Math.round(state.progress * 100)}%)`}
              </>
            ) : (
              <span role="alert">{state.message}</span>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="explode-amount" className="text-sm font-semibold">
          Explode
        </label>
        <input
          id="explode-amount"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={explode}
          disabled={state.kind !== "ready"}
          onChange={(event) => setExplode(Number(event.target.value))}
          className="accent-primary w-48"
        />
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={state.kind !== "ready"}
          onClick={() => {
            const current = scene3d.current;
            if (current)
              frame(
                current.camera,
                current.controls,
                boundsOf([current.model])
              );
          }}
        >
          <RotateCcw className="size-4" aria-hidden="true" />
          Reset view
        </Button>
        <span className="text-muted-foreground text-xs">
          Drag to turn · Ctrl + scroll or pinch to zoom
        </span>
      </div>
    </div>
  );
});
