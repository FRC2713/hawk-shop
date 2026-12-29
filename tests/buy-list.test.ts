import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "hawk-buy-list-"));
const { endpoint, signIn, jsonRequest } = await import("./http-fixture");
const list = await import("../src/pages/api/buy-list/index");
const one = await import("../src/pages/api/buy-list/[id]");
const { createProject, updateProject } =
  await import("../src/server/projectsApi/projects");
const { subscribeToKanbanEvents } = await import("../src/server/events/bus");

const cookie = await signIn();
const actor = { onshape_user_id: "slack:TRHR:UBUY", email: null };
const climber = createProject("Climber", actor).project.id;

async function send(method: "POST" | "PATCH" | "DELETE", body: any, id = "") {
  const response = await endpoint(
    id ? one : list,
    method,
    id ? { id } : undefined
  )(jsonRequest(`/api/buy-list/${id}`, method, cookie, body), {});
  return { status: response.status, body: await response.json() };
}
async function items() {
  const response = await endpoint(list, "GET")(
    new Request("http://localhost/api/buy-list", {
      headers: { Cookie: cookie },
    }),
    {}
  );
  return (await response.json()).items as any[];
}
const bearing = {
  project_id: climber,
  name: "  1/2 hex bearing ",
  part_number: "WCP-0776",
  vendor: "WCP",
  product_url: "https://wcproducts.com/products/bearings",
  quantity: 6,
};

test("an item goes from needed to ordered to received, live", async (t) => {
  const events: string[] = [];
  t.after(
    subscribeToKanbanEvents((e) => events.push(`${e.table} ${e.action}`))
  );
  const added = await send("POST", bearing);
  assert.equal(added.status, 201);
  const { item } = added.body;
  assert.equal(item.name, "1/2 hex bearing");
  assert.equal(item.project.name, "Climber");
  assert.equal(item.status, "needed");
  assert.equal(item.hawk_cad_url, null);

  for (const status of ["ordered", "received"])
    assert.equal(
      (await send("PATCH", { status }, item.id)).body.item.status,
      status
    );
  assert.equal((await send("PATCH", { status: "lost" }, item.id)).status, 400);
  assert.equal((await send("DELETE", undefined, item.id)).status, 200);
  assert.equal((await send("DELETE", undefined, item.id)).status, 404);
  assert.equal(
    (await send("PATCH", { status: "ordered" }, item.id)).status,
    404
  );
  assert.deepEqual(events, [
    "buy_list insert",
    "buy_list update",
    "buy_list update",
    "buy_list delete",
  ]);
});

test("a needed part is listed once per project, and ordering frees it", async () => {
  const { item } = (await send("POST", bearing)).body;
  const twice = await send("POST", { ...bearing, part_number: "wcp-0776" });
  assert.equal(twice.status, 409);
  assert.match(twice.body.error, /Already on the list: 6/);
  const other = createProject("Shooter", actor).project.id;
  assert.equal(
    (await send("POST", { ...bearing, project_id: other })).status,
    201
  );
  await send("PATCH", { status: "ordered" }, item.id);
  assert.equal((await send("POST", bearing)).status, 201);
  assert.equal((await items()).length, 3);
});

test("bad input is refused and nothing unsafe becomes a link", async () => {
  const before = (await items()).length;
  for (const bad of [
    { product_url: "javascript:alert(1)" },
    { hawk_cad_url: "data:text/html,x" },
    { product_url: "wcproducts" },
    { quantity: 0 },
    { quantity: 1.5 },
    { name: " " },
    { project_id: "project-nope" },
    { project_id: "" },
  ])
    assert.equal(
      (await send("POST", { ...bearing, part_number: "NEW", ...bad })).status,
      400,
      JSON.stringify(bad)
    );
  const old = createProject("Old robot", actor).project.id;
  const kept = (await send("POST", { ...bearing, project_id: old })).body.item;
  updateProject(old, { archived: true });
  const refused = await send("POST", {
    ...bearing,
    part_number: "NEW",
    project_id: old,
  });
  assert.match(refused.body.error, /archived/);
  // Something already bought for it can still be marked.
  assert.equal(
    (await send("PATCH", { status: "ordered", project_id: old }, kept.id))
      .status,
    200
  );
  assert.equal((await items()).length, before + 1);
  const anonymous = await endpoint(list, "GET")(
    new Request("http://localhost/api/buy-list"),
    {}
  );
  assert.equal(anonymous.status, 401);
});
