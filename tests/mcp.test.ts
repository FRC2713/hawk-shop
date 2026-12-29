import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, after } from "node:test";
import { createHash, randomBytes } from "node:crypto";

const directory = mkdtempSync(path.join(tmpdir(), "hawk-shop-mcp-"));
process.env.DATA_DIR = directory;
process.env.APP_URL = "https://shop.suite.test";
process.env.MCP_OAUTH_ENABLED = "true";
process.env.HAWK_SUITE_TRUST_PROXY = "true";
process.env.HAWK_SUITE_TEAM_ID = "TRHR";
process.env.HAWK_SUITE_ISSUER = "https://apps.suite.test/";
process.env.ONSHAPE_ACCESS_KEY = "fixture";
process.env.ONSHAPE_SECRET_KEY = "fixture";
delete process.env.ONSHAPE_WEBHOOK_SECRET;
delete process.env.ONSHAPE_DAILY_CALL_LIMIT;
const { memoryOnshape } = await import("./onshape-memory-adapter");
const { handleMcp } = await import("../src/server/mcp/server");
const { upsertUser } = await import("../src/server/db/users");
const { createCard, getCards } = await import("../src/server/kanbanApi/cards");
const { createEquipment } =
  await import("../src/server/equipmentApi/equipment");
const { db } = await import("../src/server/db/client");
const { equipment, statusHistory } = await import("../src/server/db/schema");
const { eq } = await import("drizzle-orm");
const actor = {
  onshape_user_id: "slack:TRHR:UALICE",
  email: null,
  name: "Alice",
};
await upsertUser(actor.onshape_user_id, "Alice");
const other = "slack:TRHR:UBOB";
await upsertUser(other, "Bob");
after(() => rmSync(directory, { recursive: true, force: true }));

const {
  insertClient,
  insertPending,
  takePending,
  approvePending,
  exchangeCode,
} = await import("../src/server/oauth/store");
async function token(
  scopes: ("shop:read" | "shop:manage" | "shop:release")[] = [
    "shop:read",
    "shop:manage",
  ],
  subject = actor.onshape_user_id,
  now = Date.now()
) {
  const client = insertClient(
    "Test client",
    ["https://client.test/callback"],
    now
  );
  const verifier = randomBytes(32).toString("base64url");
  const pending = insertPending(
    {
      clientId: client.clientId,
      subject,
      redirectUri: client.redirectUris[0],
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
      scope: scopes,
      state: null,
    },
    now
  );
  const code = approvePending(takePending(pending, subject, now)!, now);
  const result = exchangeCode(
    {
      code,
      clientId: client.clientId,
      redirectUri: client.redirectUris[0],
      verifier,
    },
    now
  );
  if ("error" in result) throw new Error(result.description);
  return result.access_token;
}
const writer = await token();
const reader = await token(["shop:read"]);
const releaser = await token(["shop:release"]);
function request(
  body: unknown,
  bearer: string | null = writer,
  extra: Record<string, string> = {},
  method = "POST"
) {
  return new Request("http://localhost/mcp", {
    method,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      ...extra,
    },
    ...(["GET", "DELETE"].includes(method)
      ? {}
      : { body: JSON.stringify(body) }),
  });
}
async function rpc(method: string, params: unknown = {}, bearer = writer) {
  const response = await handleMcp(
    request({ jsonrpc: "2.0", id: 1, method, params }, bearer)
  );
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get("cache-control"), "no-store");
  return await response.json();
}
async function call(
  name: string,
  args: Record<string, unknown>,
  bearer = writer
) {
  return (await rpc("tools/call", { name, arguments: args }, bearer)).result;
}
function value(result: any) {
  return result.structuredContent.result;
}

test("MCP requires OAuth credentials and enforces origin", async () => {
  process.env.MCP_OAUTH_ENABLED = "false";
  assert.equal((await handleMcp(request({}))).status, 404);
  process.env.MCP_OAUTH_ENABLED = "true";
  assert.equal(
    (
      await handleMcp(
        request({}, null, { "X-Token-Subject": actor.onshape_user_id })
      )
    ).status,
    401
  );
  for (const invalid of [
    "bad-token",
    "a.b.c",
    "hsk_at_" + "A".repeat(43),
    await token(undefined, "unknown"),
    await token(undefined, actor.onshape_user_id, Date.now() - 3600001),
  ]) {
    const response = await handleMcp(request({}, invalid));
    assert.equal(response.status, 401);
    assert.match(
      response.headers.get("www-authenticate")!,
      /oauth-protected-resource/
    );
    assert.match(
      response.headers.get("www-authenticate")!,
      /error="invalid_token"/
    );
  }
  assert.equal(
    (
      await handleMcp(
        request({}, writer, { Origin: "https://attacker.example" })
      )
    ).status,
    403
  );
  assert.equal((await handleMcp(request({}, writer, {}, "GET"))).status, 405);
  assert.equal(
    (await handleMcp(request({}, writer, { "Content-Type": "text/plain" })))
      .status,
    415
  );
});

test("initialization, discovery and read-only scope work across stateless requests", async () => {
  const init = await rpc("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  assert.equal(init.result.serverInfo.name, "hawk-shop");
  const tools = (await rpc("tools/list", {}, reader)).result.tools;
  assert.ok(tools.some((t: any) => t.name === "list_released_work"));
  assert.ok(!tools.some((t: any) => t.name === "assign_machine"));
  assert.ok(tools.every((t: any) => t.annotations.readOnlyHint));
  const denied = await call(
    "assign_machine",
    { card_ids: ["does-not-exist"], machine_id: null },
    reader
  );
  assert.ok(denied.isError);
  const config = value(await call("list_shop_configuration", {}, reader));
  assert.ok(config.stations.some((p: any) => p.id === "process-3d-printing"));
  assert.ok(config.statuses.some((s: any) => s.id === "backlog"));
  const members = value(await call("list_members", {}, reader));
  assert.ok(members.items.some((m: any) => m.id === other));
  assert.ok(members.items.every((m: any) => !Object.hasOwn(m, "email")));
});

test("released work filtering and bounded pagination never call CAD", async () => {
  await createCard(
    {
      id: "read-a",
      title: "Intake plate",
      content: "Keep tolerance",
      processIds: ["process-cnc-milling"],
    },
    actor
  );
  await createCard(
    {
      id: "read-b",
      title: "Printed bracket",
      processIds: ["process-3d-printing"],
    },
    actor
  );
  const result = value(
    await call("list_released_work", { query: "tolerance", limit: 1 })
  );
  assert.equal(result.total, 1);
  assert.equal(result.items[0].id, "read-a");
  const first = value(await call("list_released_work", { limit: 1 }));
  assert.equal(first.next_offset, 1);
  const second = value(
    await call("list_released_work", { limit: 1, offset: 1 })
  );
  assert.notEqual(first.items[0].id, second.items[0].id);
  assert.ok((await call("list_released_work", { limit: 101 })).isError);
  assert.ok(
    (await call("list_released_work", { invented_filter: true })).isError
  );
  assert.ok((await call("get_released_part", { card_id: "missing" })).isError);
  const detail = value(await call("get_released_part", { card_id: "read-a" }));
  assert.equal(detail.card.onshape_material, null);
  assert.equal(detail.history[0].actor_id, actor.onshape_user_id);
});

test("machine assignments, priorities and station claims preserve workflow constraints", async () => {
  const printer = await createEquipment({
    name: "MCP printer",
    processIds: ["process-3d-printing"],
  });
  for (const id of ["queue-a", "queue-b"])
    await createCard(
      { id, title: id, processIds: ["process-3d-printing"] },
      actor
    );
  // Incompatible assignments fail without changing any part.
  const incompatible = await call("assign_machine", {
    card_ids: ["queue-a", "read-a"],
    machine_id: printer.id,
  });
  assert.ok(incompatible.isError);
  assert.match(incompatible.content[0].text, /machine_lacks_process/);
  assert.equal(
    (await getCards()).cards.find((c) => c.id === "queue-a")!.machine_id,
    null
  );
  assert.ok(
    !(
      await call("assign_machine", {
        card_ids: ["queue-a"],
        machine_id: printer.id,
      })
    ).isError
  );
  const prioritized = value(
    await call("prioritize_machine_queue", {
      machine_id: printer.id,
      card_ids: ["queue-b", "queue-a"],
    })
  );
  assert.deepEqual(
    prioritized.cards.slice(0, 2).map((c: any) => c.id),
    ["queue-b", "queue-a"]
  );
  assert.ok(
    (
      await call("prioritize_machine_queue", {
        machine_id: printer.id,
        card_ids: ["read-a"],
      })
    ).isError
  );
  const queue = value(
    await call("get_machine_queue", { machine_id: printer.id, limit: 1 })
  );
  assert.equal(queue.items[0].id, "queue-b");
  const station = value(
    await call("get_station", { process_id: "process-3d-printing" })
  );
  assert.ok(station.items.some((c: any) => c.id === "queue-b"));
  assert.ok(!station.items.some((c: any) => c.id === "queue-a"));
  db.update(equipment)
    .set({ status: "maintenance" })
    .where(eq(equipment.id, printer.id))
    .run();
  const maintenance = await call("claim_part", {
    card_id: "queue-b",
    machine_id: printer.id,
  });
  assert.ok(maintenance.isError);
  assert.match(maintenance.content[0].text, /machine_needs_maintenance/);
  db.update(equipment)
    .set({ status: "available" })
    .where(eq(equipment.id, printer.id))
    .run();
  const claimed = value(
    await call("claim_part", {
      card_id: "queue-b",
      machine_id: printer.id,
      user_id: other,
    })
  );
  assert.equal(claimed.assignee, other);
  assert.equal(claimed.column_id, "in-progress");
  assert.ok((await call("claim_part", { card_id: "queue-b" })).isError);
  assert.ok(
    (await call("assign_machine", { card_ids: ["queue-b"], machine_id: null }))
      .isError
  );
  const history = db
    .select()
    .from(statusHistory)
    .where(eq(statusHistory.card_id, "queue-b"))
    .all();
  assert.equal(history.at(-1)!.actor_id, other);
  assert.equal(history.at(-1)!.device_id, actor.onshape_user_id);
  assert.equal(
    value(await call("mark_part_done", { card_id: "queue-b" })).column_id,
    "review"
  );
  assert.ok(
    (await call("send_part_back", { card_id: "queue-b", reason: " " })).isError
  );
  assert.equal(
    value(
      await call("send_part_back", {
        card_id: "queue-b",
        reason: "Check the hole",
      })
    ).column_id,
    "in-progress"
  );
  await call("mark_part_done", { card_id: "queue-b" });
  assert.equal(
    value(await call("approve_part", { card_id: "queue-b" })).column_id,
    "done"
  );
  assert.equal(
    value(await call("list_released_work", { query: "queue-b" })).total,
    0
  );
  assert.equal(
    value(
      await call("list_released_work", { query: "queue-b", include_done: true })
    ).total,
    1
  );
});

test("a part's details can be edited, all or nothing", async () => {
  const mill = await createEquipment({
    name: "MCP mill",
    processIds: ["process-cnc-milling"],
  });
  await createCard(
    {
      id: "edit",
      title: "Edit me",
      content: "Old note",
      dueDate: "2027-01-01",
      processIds: ["process-cnc-milling"],
      machineId: mill.id,
    },
    actor
  );
  const edited = value(
    await call("edit_part", {
      card_id: "edit",
      due_date: null,
      quantity: 4,
      notes: " New note ",
    })
  );
  assert.equal(edited.due_date, null);
  assert.equal(edited.quantity_to_make, 4);
  assert.equal(edited.content, "New note");
  assert.equal(edited.machine_id, mill.id);
  assert.deepEqual(
    edited.processes.map((p: any) => p.id),
    ["process-cnc-milling"]
  );

  // The machine can't print, so nothing changes, not even the quantity.
  const lacking = await call("edit_part", {
    card_id: "edit",
    quantity: 9,
    process_ids: ["process-3d-printing"],
  });
  assert.match(lacking.content[0].text, /machine_lacks_process/);
  for (const bad of [
    { process_ids: ["made-up"] },
    { process_ids: [] },
    { project_id: "made-up", quantity: 9 },
    { quantity: 0 },
    { due_date: "tomorrow" },
    {},
  ])
    assert.ok((await call("edit_part", { card_id: "edit", ...bad })).isError);
  const kept = value(await call("get_released_part", { card_id: "edit" })).card;
  assert.equal(kept.quantity_to_make, 4);
  assert.equal(kept.processes[0].id, "process-cnc-milling");

  await call("assign_machine", { card_ids: ["edit"], machine_id: null });
  const moved = value(
    await call("edit_part", {
      card_id: "edit",
      process_ids: ["process-3d-printing", "process-3d-printing"],
    })
  );
  assert.deepEqual(
    moved.processes.map((p: any) => p.id),
    ["process-3d-printing"]
  );
  const missing = await call("edit_part", { card_id: "gone", quantity: 1 });
  assert.match(missing.content[0].text, /Card not found/);
  assert.ok(
    (await call("edit_part", { card_id: "edit", quantity: 1 }, reader)).isError
  );
});

test("the shop briefing covers the shop or one project", async () => {
  await createCard(
    { id: "brief", title: "Late part", dueDate: "2020-01-01" },
    actor
  );
  const shop = value(await call("get_shop_briefing", { limit: 50 }, reader));
  assert.ok(shop.overdue.items.some((c: any) => c.id === "brief"));
  assert.ok(shop.ready_to_start.items.some((c: any) => c.id === "brief"));
  const project = value(
    await call("get_shop_briefing", { project_id: "none" }, reader)
  );
  assert.equal(project.overdue.total, 0);
  assert.equal(project.ready_to_start.total, 0);
});

test("a machine is taken out of service and returned", async () => {
  const lathe = await createEquipment({
    name: "MCP lathe",
    processIds: ["process-cnc-milling"],
  });
  await createCard(
    { id: "lathe-part", title: "Shaft", machineId: lathe.id },
    actor
  );
  const flag = (machine_id: string, note: string, bearer = writer) =>
    call("flag_machine_maintenance", { machine_id, note }, bearer);
  assert.ok((await flag(lathe.id, " ")).isError);
  assert.ok((await flag(lathe.id, "Chuck slips", reader)).isError);
  assert.match(
    (await flag("made-up", "Chuck slips")).content[0].text,
    /Machine not found/
  );
  const flagged = value(await flag(lathe.id, " Chuck slips "));
  assert.equal(flagged.machine.status, "maintenance");
  assert.equal(flagged.machine.maintenance_note, "Chuck slips");
  assert.equal(flagged.machine.maintenance_reported_by, "Alice");
  assert.deepEqual(
    flagged.assigned_parts.map((p: any) => p.id),
    ["lathe-part"]
  );
  const claim = { card_id: "lathe-part" };
  assert.match(
    (await call("claim_part", claim)).content[0].text,
    /machine_needs_maintenance/
  );
  const cleared = value(
    await call("clear_machine_maintenance", { machine_id: lathe.id })
  );
  assert.equal(cleared.machine.status, null);
  assert.equal(cleared.machine.maintenance_note, null);
  assert.ok(cleared.machine.last_maintenance_at);
  assert.ok(!(await call("claim_part", claim)).isError);
});

test("shop metrics cover the requested dates", async () => {
  const metrics = (start_date: string, end_date: string) =>
    call("get_shop_metrics", { start_date, end_date }, reader);
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  // queue-b was approved earlier in this file.
  const recent = value(await metrics(day(-1), day(1)));
  assert.ok(recent.cycle.samples >= 1);
  assert.ok(recent.weeks.some((w: any) => w.cards_done >= 1));
  const old = value(await metrics("2020-01-01", "2020-01-31"));
  assert.equal(old.cycle.samples, 0);
  assert.deepEqual(old.weeks, []);
  assert.match(
    (await metrics("2027-02-01", "2027-01-01")).content[0].text,
    /on or before/
  );
  assert.ok((await metrics("last week", "today")).isError);
});

test("a project is created once per name and reopened if archived", async () => {
  const { updateProject } = await import("../src/server/projectsApi/projects");
  const create = (name: string, bearer = writer) =>
    call("create_project", { name }, bearer);
  assert.ok((await create("Shooter", reader)).isError);
  assert.ok((await create("  ")).isError);
  assert.ok((await create("x".repeat(61))).isError);
  const first = value(await create(" Shooter  v2 "));
  assert.equal(first.created, true);
  assert.equal(first.project.name, "Shooter v2");
  assert.equal(first.project.created_by, actor.onshape_user_id);
  updateProject(first.project.id, { archived: true });
  const again = value(await create("shooter V2"));
  assert.equal(again.created, false);
  assert.equal(again.project.id, first.project.id);
  assert.equal(again.project.archived_at, null);
  await createCard({ id: "to-project", title: "Hood" }, actor);
  const moved = value(
    await call("edit_part", {
      card_id: "to-project",
      project_id: first.project.id,
    })
  );
  assert.equal(moved.project.name, "Shooter v2");
});

test("releasing parts needs its own scope", async (t) => {
  const onshape = memoryOnshape(t);
  const names = async (bearer: string) =>
    (await rpc("tools/list", {}, bearer)).result.tools.map((t: any) => t.name);
  assert.deepEqual(await names(releaser), ["get_part_studio", "release_parts"]);
  // A connection approved for shop:manage must not gain it.
  assert.ok(!(await names(writer)).includes("release_parts"));
  const denied = await call("get_part_studio", {
    onshape_url: "https://cad.onshape.com/documents/d/w/w/e/e",
  });
  assert.ok(denied.isError);
  assert.equal(onshape.requests.length, 0);
});

test("parts are read from a Part Studio link and released to Backlog", async (t) => {
  const onshape = memoryOnshape(t, (request) =>
    request.method === "POST"
      ? Response.json({ id: "cut", name: "Release V1" })
      : Response.json([
          {
            partId: "JHD",
            name: "Gusset",
            partNumber: "MCP-001",
            description: "A gusset",
            material: { displayName: "PLA" },
            microversionId: "micro",
          },
        ])
  );
  const onshape_url =
    "https://cad.onshape.com/documents/mcp-doc/w/work/e/studio?renderMode=0";
  const studio = value(
    await call("get_part_studio", { onshape_url }, releaser)
  );
  assert.equal(studio.parts[0].part_number, "MCP-001");
  assert.equal(studio.parts[0].released, null);
  assert.deepEqual(studio.parts[0].suggestion.process_ids, [
    "process-3d-printing",
  ]);
  assert.ok(studio.projects.some((p: any) => p.id === "project-miscellaneous"));
  const wanted = {
    part_id: "JHD",
    quantity: 3,
    process_ids: ["process-3d-printing"],
  };
  const args = {
    onshape_url,
    project_id: "project-miscellaneous",
    due_date: "2027-01-05",
    parts: [wanted],
  };
  const released = value(await call("release_parts", args, releaser));
  assert.deepEqual(released.created_version, { id: "cut", name: "Release V1" });
  assert.equal(released.results[0].error, null);
  const card = (await getCards()).cards.find(
    (c) => c.id === released.results[0].card_id
  )!;
  assert.equal(card.title, "MCP-001");
  assert.equal(card.column_id, "backlog");
  assert.equal(card.quantity_to_make, 3);
  assert.equal(card.due_date, "2027-01-05");
  assert.equal(card.created_by, actor.onshape_user_id);
  assert.equal(card.onshape_version_id, "cut");

  const sent = onshape.requests.length;
  const repeat = value(await call("release_parts", args, releaser));
  assert.match(repeat.results[0].error, /already released/);
  assert.equal(repeat.created_version, null);
  const twice = await call(
    "release_parts",
    { ...args, parts: [wanted, wanted] },
    releaser
  );
  assert.match(twice.content[0].text, /listed twice/);
  for (const bad of [
    "https://attacker.example/documents/d/w/w/e/e",
    "https://cad.onshape.com/documents/d/m/micro/e/e",
    "https://cad.onshape.com/documents/d",
  ]) {
    const refused = await call(
      "get_part_studio",
      { onshape_url: bad },
      releaser
    );
    assert.ok(refused.isError);
    assert.match(refused.content[0].text, /full Onshape link/);
  }
  assert.equal(onshape.requests.length, sent, "refusals never reach Onshape");
});

test("an Onshape failure reaches the client as a useful error", async (t) => {
  memoryOnshape(t, () => new Response(null, { status: 402 }));
  const result = await call(
    "get_part_studio",
    { onshape_url: "https://cad.onshape.com/documents/broke/v/v/e/e" },
    releaser
  );
  assert.ok(result.isError);
  assert.match(result.content[0].text, /allocation used up/);
});

test("malformed and oversized streamed requests are rejected", async () => {
  const malformed = request({});
  const response = await handleMcp(new Request(malformed, { body: "{" }));
  assert.equal(response.status, 400);
  const oversized = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(256 * 1024 + 1));
      controller.close();
    },
  });
  const large = new Request("http://localhost/mcp", {
    method: "POST",
    headers: malformed.headers,
    body: oversized,
    duplex: "half",
  } as RequestInit);
  assert.equal((await handleMcp(large)).status, 413);
});
