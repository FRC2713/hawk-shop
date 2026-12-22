import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inferProcesses,
  namedProcesses,
  type AvailableProcess,
} from "../src/onshape_connector/utils/inferProcesses";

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
  const sheet = { hasFlatPattern: true, name: "Bracket" };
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
  // A printed spacer is printed, whatever its name says.
  assert.deepEqual(infer({ name: "Spacer", material: "PLA" }), ["3D Printing"]);
});

test("a metal solid needs a telling name; otherwise nothing is guessed", () => {
  const material = "6061-T6 Aluminum";
  assert.deepEqual(infer({ material, name: "IntakePlate_2" }), ["CNC Router"]);
  assert.deepEqual(infer({ material: "Steel", name: "Gusset" }), [
    "Fiber Laser",
  ]);
  assert.deepEqual(infer({ material, name: "hex-shaft" }), ["Lathe"]);
  assert.deepEqual(infer({ material, name: "Front Tube" }), [
    "Sawing",
    "CNC Milling",
  ]);
  for (const name of ["Bearing block", "Template", "Platelet"])
    assert.equal(infer({ material, name }), undefined, name);
  assert.equal(infer({ material: "Unknown" }), undefined);
  assert.equal(infer({}), undefined);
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
