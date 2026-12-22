import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inferProcesses,
  namedProcesses,
  type AvailableProcess,
} from "../src/onshape_connector/utils/inferProcesses";
import { thicknessFromInertia } from "../src/onshape_connector/utils/thickness";

const all: AvailableProcess[] = [
  ["process-3d-printing", "3D Printing"],
  ["process-cnc-milling", "CNC Milling"],
  ["process-cnc-router", "CNC Router"],
  ["process-laser-co2", "CO2 Laser"],
  ["process-laser-cutting", "Laser Cutting"],
  ["process-laser-fiber", "Fiber Laser"],
  ["process-lathe", "Lathe"],
  ["process-press-brake", "Press Brake"],
  ["process-sawing", "Sawing"],
  ["process-other", "Other"],
].map(([id, name]) => ({ id: id!, name: name!, hasMachine: false }));
const infer = (part: Parameters<typeof inferProcesses>[0], available = all) =>
  inferProcesses(part, available)?.processIds.map(
    (id) => available.find((process) => process.id === id)!.name
  );

test("sheet metal is laser cut then bent; bent plastic is routed first", () => {
  const sheet = { hasFlatPattern: true };
  const metal = ["Fiber Laser", "Press Brake"];
  assert.deepEqual(infer({ ...sheet, material: "5052 Aluminum" }), metal);
  assert.deepEqual(infer(sheet), metal);
  assert.deepEqual(infer({ ...sheet, material: "Polycarbonate" }), [
    "CNC Router",
    "Press Brake",
  ]);
});

test("solid material decides plastics and wood", () => {
  for (const [material, expected] of [
    ["PLA", "3D Printing"],
    ["PETG", "3D Printing"],
    ["ABS", "3D Printing"],
    ["Nylon 6/6", "3D Printing"],
    ["PC-ABS", "3D Printing"],
    ["Generic Plastic", "3D Printing"],
    ["Polycarbonate", "CNC Router"],
    ["Delrin", "CNC Router"],
    ["Acrylic", "CO2 Laser"],
    ["Baltic Birch Plywood", "CO2 Laser"],
  ] as const)
    assert.deepEqual(infer({ material }), [expected], material);
});

test("a metal solid goes by thickness, never by name", () => {
  const metal = (thicknessInches?: number, material = "6061-T6 Aluminum") =>
    infer({ material, thicknessInches });
  assert.deepEqual(metal(0.125), ["Fiber Laser"]);
  assert.deepEqual(metal(0.179, "Steel"), ["Fiber Laser"]);
  for (const thickness of [0.1874, 0.1875, 0.25, 2])
    assert.deepEqual(metal(thickness), ["CNC Router"], String(thickness));
  assert.equal(metal(undefined), undefined);
  // Thickness means nothing without a known metal.
  assert.equal(infer({ thicknessInches: 0.1 }), undefined);
  assert.deepEqual(infer({ material: "PLA", thicknessInches: 0.1 }), [
    "3D Printing",
  ]);
  // A mill in the shop doesn't take the router's work.
  const mill = all.map((process) => ({
    ...process,
    hasMachine: process.name === "CNC Milling",
  }));
  assert.deepEqual(infer({ material: "Steel", thicknessInches: 1 }, mill), [
    "CNC Router",
  ]);
});

/** Mass properties of boxes (inches, signed mass so a hole is negative). */
function massOf(boxes: { size: number[]; at?: number[]; hole?: boolean }[]) {
  const inch = 0.0254;
  let mass = 0;
  const second = [0, 0, 0];
  for (const { size, at = [0, 0, 0], hole } of boxes) {
    const m =
      2700 * size.reduce((v, side) => v * side * inch, 1) * (hole ? -1 : 1);
    mass += m;
    size.forEach((side, axis) => {
      second[axis]! += m * inch ** 2 * (side ** 2 / 12 + at[axis]! ** 2);
    });
  }
  const [x, y, z] = second as [number, number, number];
  return {
    hasMass: true,
    mass: [mass],
    principalInertia: [y + z, x + z, x + y],
  };
}

test("thickness comes out of the moments of inertia, holes and all", () => {
  const close = (body: object, inches: number) =>
    assert.ok(Math.abs(thicknessFromInertia(body)! - inches) < 1e-6);
  close(massOf([{ size: [12, 6, 0.125] }]), 0.125);
  close(massOf([{ size: [0.1875, 40, 3] }]), 0.1875);
  close(
    massOf([
      { size: [12, 6, 0.25] },
      { size: [2, 2, 0.25], at: [3, 0, 0], hole: true },
      { size: [2, 2, 0.25], at: [-3, 0, 0], hole: true },
    ]),
    0.25
  );
  // A 1x1 tube with 1/16" walls is not thin stock.
  const tube = massOf([
    { size: [20, 1, 1] },
    { size: [20, 0.875, 0.875], hole: true },
  ]);
  assert.ok(thicknessFromInertia(tube)! > 1);
  for (const body of [
    {},
    { hasMass: false, mass: [0], principalInertia: [0, 0, 0] },
    { mass: [1], principalInertia: [] },
    { mass: [1], principalInertia: [1, 1, 3] },
  ])
    assert.equal(thicknessFromInertia(body), undefined);
});

test("a process the shop has a machine for wins, and custom ids match by name", () => {
  const sheet = { hasFlatPattern: true };
  const equipped = all.map((process) => ({
    ...process,
    hasMachine: process.name === "Laser Cutting",
  }));
  assert.deepEqual(infer(sheet, equipped), ["Laser Cutting", "Press Brake"]);
  assert.deepEqual(
    infer({ material: "PLA" }, [
      { id: "process-123", name: "3d printing", hasMachine: true },
    ]),
    ["3d printing"]
  );
  // Half an answer would release a part that never gets bent.
  assert.equal(
    infer(
      sheet,
      all.filter(({ name }) => name !== "Press Brake")
    ),
    undefined
  );
});

test("a custom property counts only when its whole value is process names", () => {
  const named = (value: string) =>
    namedProcesses({ anything: value }, all)?.processIds;
  assert.deepEqual(named("CNC Router"), ["process-cnc-router"]);
  assert.deepEqual(named("fiber laser, Press Brake"), [
    "process-laser-fiber",
    "process-press-brake",
  ]);
  for (const value of ["", "Other", "Lathe-ish", "Lathe, anodize"])
    assert.equal(named(value), undefined, value);
  assert.equal(namedProcesses(undefined, all), null);
});
