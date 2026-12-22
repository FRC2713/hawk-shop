import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { releasePanelQuery } from "../src/lib/api/onshape";
import { updatePartNumber } from "../src/lib/api/partActions";

const scope = {
  documentId: "doc",
  instanceType: "w",
  instanceId: "workspace",
  elementId: "studio",
};
const panel = (partNumber: string) =>
  Response.json({ parts: [{ partNumber }], processes: [], projectId: null });

function setup(t: import("node:test").TestContext) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  t.after(() => client.clear());
  return client;
}

test("an accepted part number reloads only the panel it was typed in", async (t) => {
  const client = setup(t);
  let saved = false;
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    if (String(input).includes("/actions")) {
      saved = true;
      return Response.json({ success: true });
    }
    reads++;
    return panel(saved ? "new" : "old");
  });
  const shown = releasePanelQuery(scope);
  const other = releasePanelQuery({ ...scope, elementId: "other" });
  await Promise.all([client.fetchQuery(shown), client.fetchQuery(other)]);
  t.after(new QueryObserver(client, shown).subscribe(() => {}));
  await updatePartNumber(
    { ...scope, partId: "part", partNumber: "new" },
    client
  );
  const number = (query: typeof shown) =>
    client.getQueryData(query.queryKey)?.parts[0]?.partNumber;
  assert.equal(number(shown), "new");
  assert.equal(number(other), "old");
  assert.equal(reads, 3);
});

test("a rejected part number returns its error and reloads nothing", async (t) => {
  const client = setup(t);
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    if (String(input).includes("/actions"))
      return Response.json(
        { success: false, error: "Workspace locked" },
        { status: 400 }
      );
    reads++;
    return panel("old");
  });
  const query = releasePanelQuery(scope);
  await client.fetchQuery(query);
  assert.deepEqual(
    await updatePartNumber(
      { ...scope, partId: "part", partNumber: "requested" },
      client
    ),
    { success: false, error: "Workspace locked" }
  );
  assert.equal(reads, 1);
});
