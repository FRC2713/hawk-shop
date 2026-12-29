import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { endpoint } from "./http-fixture";
import { sessionRequest } from "./request-context";
const dir = mkdtempSync(join(tmpdir(), "hawk-panel-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = join(dir, "shop.db");
process.env.ONSHAPE_ACCESS_KEY = "fixture";
process.env.ONSHAPE_SECRET_KEY = "fixture";
delete process.env.ONSHAPE_WEBHOOK_SECRET;
delete process.env.ONSHAPE_DAILY_CALL_LIMIT;
after(() => rmSync(dir, { recursive: true, force: true }));
// Imported after the environment is set: it opens the database.
const { memoryOnshape } = await import("./onshape-memory-adapter");
const route = await import("../src/pages/api/onshape/release");
const get = endpoint(route, "GET");
const post = endpoint(route, "POST");
const { db } = await import("../src/server/db/client");
const { kanbanCards } = await import("../src/server/db/schema");
const { onshapeCallsToday } = await import("../src/lib/onshapeApi/cache");
const { eq } = await import("drizzle-orm");

const url = "http://localhost/api/onshape/release";
const PROJECT = "project-miscellaneous";
type Scope = Record<
  "documentId" | "instanceType" | "instanceId" | "elementId",
  string
>;
const studio = (documentId: string, instanceType = "w"): Scope => ({
  documentId,
  instanceType,
  instanceId: instanceType === "w" ? "workspace" : "version",
  elementId: "studio",
});
async function panel(scope: Scope) {
  const response = await get(
    new Request(`${url}?${new URLSearchParams(scope)}`, {
      headers: sessionRequest("student").headers,
    }),
    {}
  );
  const body = await response.json();
  assert.equal(response.status, 200, body.error);
  return body as import("../src/lib/releasePanel").ReleasePanelData;
}
async function release(scope: Scope, parts: object[], extra: object = {}) {
  const response = await post(
    new Request(url, {
      method: "POST",
      headers: {
        ...Object.fromEntries(sessionRequest("student").headers),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ...scope, projectId: PROJECT, parts, ...extra }),
    }),
    {}
  );
  return { status: response.status, body: await response.json() };
}
const wanted = (partId: string, extra: object = {}) => ({
  partId,
  quantity: 2,
  processIds: ["process-cnc-milling"],
  ...extra,
});
const part = (partId: string, extra: object = {}) => ({
  partId,
  name: partId,
  partNumber: partId.toUpperCase(),
  description: "A part",
  material: { displayName: "6061 Aluminum" },
  microversionId: `${partId}-micro`,
  ...extra,
});
const cardsFor = (documentId: string) =>
  db
    .select()
    .from(kanbanCards)
    .where(eq(kanbanCards.onshape_document_id, documentId))
    .all();

test("one parts read fills in every part, and flat bodies become sheet metal", async (t) => {
  const onshape = memoryOnshape(t, () =>
    Response.json([
      part("bent"),
      part("bent-flat", { isFlattenedBody: true, unflattenedPartId: "bent" }),
      part("printed", { material: { displayName: "PLA" } }),
      part("named", { customProperties: { "57f": "CNC Router" } }),
      part("bare", { material: undefined, partNumber: "" }),
    ])
  );
  const data = await panel(studio("infer"));
  assert.deepEqual(
    Object.fromEntries(
      data.parts.map(({ partId, suggestion }) => [
        partId,
        suggestion.processIds,
      ])
    ),
    {
      bent: ["process-laser-fiber", "process-press-brake"],
      printed: ["process-3d-printing"],
      named: ["process-cnc-router"],
      bare: [],
    }
  );
  assert.equal(data.projectId, null);
  assert.equal(onshape.requests.length, 1);
  assert.equal(
    new URL(onshape.requests[0]!.url).searchParams.get("includeFlatParts"),
    "true"
  );
  await panel(studio("infer"));
  assert.equal(onshape.requests.length, 1);
});

/** What Onshape reports for a flat aluminum plate, `inches` thick. */
const plate = (inches: number) => {
  const [x, y, z] = [0.3, 0.2, inches * 0.0254].map((side) => side ** 2 / 12);
  return {
    hasMass: true,
    mass: [2, 2, 2],
    principalInertia: [2 * (y! + z!), 2 * (x! + z!), 2 * (x! + y!)],
  };
};

test("metal solids share one thickness read, repeated only after an edit", async (t) => {
  let edit = 1;
  const onshape = memoryOnshape(t, (request) =>
    request.url.includes("/massproperties")
      ? Response.json({
          bodies: { sheet: plate(0.125), Shaft: plate(0.25) },
        })
      : Response.json([
          part("sheet", { microversionId: `sheet-${edit}` }),
          part("Shaft"),
          part("weightless"),
        ])
  );
  const massReads = () =>
    onshape.requests.filter((request) => request.url.includes("/mass"));
  const { partStudioFreshness } =
    await import("../src/lib/onshapeApi/partStudioFreshness");
  const scope = studio("thick-doc");
  const suggested = async () =>
    (await panel(scope)).parts.map(({ suggestion }) => suggestion.processIds);
  const expected = [["process-laser-fiber"], ["process-cnc-router"], []];
  assert.deepEqual(await suggested(), expected);
  assert.equal(
    new URL(massReads()[0]!.url).searchParams.get("massAsGroup"),
    "false"
  );
  // Read again with nothing changed: the thicknesses still stand.
  partStudioFreshness.discard(scope as never);
  assert.deepEqual(await suggested(), expected);
  assert.equal(onshape.requests.length, 3);
  assert.equal(massReads().length, 1);
  edit = 2;
  partStudioFreshness.discard(scope as never);
  await suggested();
  assert.equal(massReads().length, 2);
});

test("a failed thickness read leaves metal for the member to pick", async (t) => {
  t.mock.method(console, "error", () => {});
  memoryOnshape(t, (request) =>
    request.url.includes("/massproperties")
      ? Response.json({ message: "No" }, { status: 500 })
      : Response.json([part("unread")])
  );
  const [shown] = (await panel(studio("unread-doc"))).parts;
  assert.deepEqual(shown!.suggestion.processIds, []);
});

test("a workspace release cuts one version and makes every card from it", async (t) => {
  const onshape = memoryOnshape(t, (request) =>
    request.method === "POST"
      ? Response.json({ id: "cut", name: "Release V1" })
      : Response.json([part("w-one"), part("w-two")])
  );
  const scope = studio("cut-doc");
  await panel(scope);
  const before = onshapeCallsToday();
  const { status, body } = await release(
    scope,
    [wanted("w-one"), wanted("w-two")],
    { dueDate: "2027-01-05" }
  );
  assert.equal(status, 200, body.error);
  assert.deepEqual(body.createdVersion, { id: "cut", name: "Release V1" });
  assert.equal(body.results.length, 2);
  // The version and one parts read at it, however many parts.
  assert.equal(onshapeCallsToday() - before, 2);
  assert.deepEqual(onshape.paths(), [
    // Opening the panel: the parts, and the metal ones' thickness.
    "/api/v12/parts/d/cut-doc/w/workspace/e/studio",
    "/api/v12/partstudios/d/cut-doc/w/workspace/e/studio/massproperties",
    "/api/v12/documents/d/cut-doc/versions",
    "/api/v12/parts/d/cut-doc/v/cut/e/studio",
  ]);
  const cards = cardsFor("cut-doc");
  assert.equal(cards.length, 2);
  for (const card of cards) {
    assert.equal(card.onshape_instance_type, "v");
    assert.equal(card.onshape_version_id, "cut");
    assert.equal(card.onshape_version_name, "Release V1");
    assert.equal(card.quantity_to_make, 2);
    assert.equal(card.due_date, "2027-01-05");
  }

  // The next visit remembers the choices and won't duplicate by accident.
  const after = await panel(scope);
  assert.equal(after.projectId, PROJECT);
  assert.deepEqual(after.parts[0]!.suggestion, {
    processIds: ["process-cnc-milling"],
    reason: "Same as its last release",
    quantity: 2,
  });
  assert.equal(after.parts[0]!.released?.versionName, "Release V1");
  const sent = onshape.requests.length;
  const repeat = await release(scope, [wanted("w-one")]);
  assert.match(repeat.body.results[0].error, /already released/);
  assert.equal(onshape.requests.length, sent, "no version for a refusal");
  const again = await release(scope, [wanted("w-one", { again: true })]);
  assert.ok(again.body.results[0].cardId);
});

test("blocked parts cut no version and don't stop the others", async (t) => {
  const onshape = memoryOnshape(t, (request) =>
    request.method === "POST"
      ? Response.json({ id: "partial", name: "V" })
      : Response.json([part("fine"), part("bare2", { material: undefined })])
  );
  const scope = studio("blocked-doc");
  const refused = await release(scope, [wanted("bare2"), wanted("gone")]);
  assert.equal(refused.body.createdVersion, null);
  assert.deepEqual(refused.body.results, [
    { partId: "bare2", error: "This part has no material." },
    { partId: "gone", error: "This part is no longer in the Part Studio." },
  ]);
  assert.equal(onshape.requests.length, 1);
  const mixed = await release(scope, [wanted("bare2"), wanted("fine")]);
  assert.deepEqual(
    cardsFor("blocked-doc").map((card) => card.title),
    ["FINE"]
  );
  assert.equal(mixed.body.results.length, 2);
});

test("an unknown project or process cuts no version and makes no card", async (t) => {
  const onshape = memoryOnshape(t, () => Response.json([part("choice")]));
  const scope = studio("choice-doc");
  const project = await release(scope, [wanted("choice")], {
    projectId: "made-up",
  });
  assert.match(project.body.results[0].error, /project no longer exists/);
  assert.equal(onshape.requests.length, 0);
  const process = await release(scope, [
    wanted("choice", { processIds: ["process-cnc-milling", "made-up"] }),
  ]);
  assert.match(process.body.results[0].error, /processes no longer exists/);
  assert.equal(process.body.createdVersion, null);
  assert.ok(onshape.requests.every((request) => request.method === "GET"));
  assert.equal(cardsFor("choice-doc").length, 0);
});

test("a part edited since the panel loaded is not released on old choices", async (t) => {
  memoryOnshape(t, (request) => {
    if (request.method === "POST") return Response.json({ id: "drift" });
    const cut = request.url.includes("/v/drift/");
    return Response.json([
      part("drift", { material: { displayName: cut ? "PLA" : "Steel" } }),
    ]);
  });
  const { body } = await release(studio("drift-doc"), [wanted("drift")]);
  assert.match(body.results[0].error, /changed in Onshape/);
  assert.equal(cardsFor("drift-doc").length, 0);
});

test("a version release makes no version, and a refused one is reported", async (t) => {
  const onshape = memoryOnshape(t, (request) => {
    if (request.method === "POST")
      return Response.json({ message: "No write access" }, { status: 403 });
    return request.url.includes("/versions/")
      ? Response.json({ name: "V7" })
      : Response.json([part("versioned")]);
  });
  const version = studio("version-doc", "v");
  const { body } = await release(version, [wanted("versioned")]);
  assert.equal(body.createdVersion, null);
  assert.ok(body.results[0].cardId);
  assert.ok(onshape.requests.every((request) => request.method === "GET"));
  assert.equal((await panel(version)).parts[0]!.released?.sameVersion, true);

  const failed = await release(studio("readonly-doc"), [
    wanted("versioned", { again: true }),
  ]);
  assert.equal(failed.status, 409);
  assert.equal(cardsFor("readonly-doc").length, 0);
});

test("incomplete requests are refused before Onshape", async (t) => {
  const onshape = memoryOnshape(t);
  const scope = studio("invalid-doc");
  for (const [parts, extra] of [
    [[], {}],
    [[wanted("a", { processIds: [] })], {}],
    [[wanted("a", { quantity: 0 })], {}],
    [[wanted("a"), wanted("a")], {}],
    [[wanted("a")], { projectId: "" }],
    [[wanted("a")], { instanceType: "m" }],
  ] as const)
    assert.equal((await release(scope, [...parts], extra)).status, 400);
  assert.equal(onshape.requests.length, 0);
});
