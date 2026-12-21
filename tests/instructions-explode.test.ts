import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { prepareExplode } from "../src/components/instructions/ExplodedViewer";
import type { ExplodeGroup } from "../src/lib/instructions/shared";

/** A box mesh named like a glTF instance node, centered at `at`. */
function part(name: string, size: number[], at: number[]) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(size[0], size[1], size[2]),
    new THREE.MeshBasicMaterial()
  );
  const node = new THREE.Object3D();
  node.name = name.replace(/[^\w]/g, "_");
  node.userData.name = name;
  node.position.set(at[0], at[1], at[2]);
  node.add(mesh);
  return node;
}

function centerOf(node: THREE.Object3D) {
  return new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
}

test("mated parts slide off the biggest part along their axes, stacked ones further", () => {
  const model = new THREE.Group();
  const top = new THREE.Object3D();
  top.userData.name = "Console";
  model.add(top);
  const handle = part("Handle <1>", [0.1, 0.03, 0.03], [0, 0.025, 0]);
  const plate = part("Plate <1>", [1, 0.02, 1], [0, 0, 0]);
  const washer = part("Washer <1>", [0.06, 0.01, 0.06], [0.3, 0.015, 0]);
  const bolt = part("Bolt <1>", [0.02, 0.1, 0.02], [0.3, 0.01, 0]);
  // Not mated to anything: fans out from the middle instead.
  const loose = part("Sticker <1>", [0.05, 0.001, 0.05], [-0.3, 0.011, 0.3]);
  top.add(handle, plate, washer, bolt, loose);

  const Y: [number, number, number] = [0, 1, 0];
  // The handle has the most mates, but the plate is far bigger.
  const groups: ExplodeGroup[] = [
    {
      path: [],
      children: [
        {
          name: "Handle <1>",
          links: [
            { to: "Plate <1>", axis: Y },
            { to: "Washer <1>", axis: Y },
            { to: "Bolt <1>", axis: null },
          ],
        },
        {
          name: "Plate <1>",
          links: [
            { to: "Handle <1>", axis: Y },
            { to: "Washer <1>", axis: Y },
          ],
        },
        {
          name: "Washer <1>",
          links: [
            { to: "Plate <1>", axis: Y },
            { to: "Bolt <1>", axis: Y },
          ],
        },
        {
          name: "Bolt <1>",
          links: [
            // The bolt's own connector points down, the sign is chosen later.
            { to: "Washer <1>", axis: [0, -1, 0] },
            { to: "Handle <1>", axis: null },
          ],
        },
      ],
    },
  ];
  const before = new Map(
    [handle, plate, washer, bolt, loose].map((node) => [node, centerOf(node)])
  );
  const { apply, traces } = prepareExplode(model, groups);

  apply(0);
  for (const [node, center] of before)
    assert.ok(centerOf(node).distanceTo(center) < 1e-9, node.userData.name);
  assert.equal(traces.visible, false);

  apply(1);
  const moved = (node: THREE.Object3D) => centerOf(node).sub(before.get(node)!);
  assert.ok(moved(plate).length() < 1e-9, "the biggest part stays put");
  for (const node of [handle, washer, bolt]) {
    const move = moved(node);
    assert.ok(move.y > 0, `${node.userData.name} goes up, away from the plate`);
    assert.ok(Math.hypot(move.x, move.z) < 1e-9, "straight along the axis");
  }
  // The bolt comes off the washer, so it ends up past it and clear of it.
  assert.ok(moved(bolt).y > moved(washer).y);
  const washerBox = new THREE.Box3().setFromObject(washer);
  const boltBox = new THREE.Box3().setFromObject(bolt);
  assert.ok(boltBox.min.y >= washerBox.max.y - 1e-9, "bolt clears the washer");
  // The loose part fans out instead, and gets no line.
  assert.ok(moved(loose).length() > 0);
  assert.equal(traces.visible, true);
  const segments = traces.geometry.attributes.position.count / 2;
  assert.equal(segments, 3);

  // Each dashed line runs from where the part sits to where it is now.
  const positions = traces.geometry.attributes.position;
  const ends = Array.from({ length: segments }, (_, i) =>
    new THREE.Vector3().fromBufferAttribute(positions, i * 2 + 1)
  );
  assert.ok(ends.some((end) => end.distanceTo(centerOf(bolt)) < 1e-6));

  const full = moved(bolt).y;
  apply(0.5);
  assert.ok(
    Math.abs(moved(bolt).y - full / 2) < 1e-9,
    "half the slider, half as far"
  );
});

test("without axes everything fans out as before", () => {
  const model = new THREE.Group();
  const a = part("A <1>", [0.1, 0.1, 0.1], [-0.2, 0, 0]);
  const b = part("B <1>", [0.1, 0.1, 0.1], [0.2, 0, 0]);
  model.add(a, b);
  const { apply, traces } = prepareExplode(model, []);
  apply(1);
  assert.ok(centerOf(a).x < -0.2);
  assert.ok(centerOf(b).x > 0.2);
  assert.equal(traces.visible, false);
});
