import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import type { PanelPart } from "../src/lib/releasePanel";

const part = (partId: string, extra: Partial<PanelPart> = {}): PanelPart => ({
  partId,
  name: `${partId} name`,
  partNumber: partId,
  material: "PLA",
  isHidden: false,
  thumbnailUrl: `/thumb/${partId}`,
  issues: [],
  released: null,
  suggestion: {
    processIds: ["print"],
    reason: "Made of PLA",
    quantity: 1,
  },
  ...extra,
});
const open = { processIds: [], reason: null, quantity: 1 };

test("one click releases a part; all of them take a selection and one process", async () => {
  const bundle = await build({
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import { createRoot } from 'react-dom/client';
        import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
        import { ReleasePanel } from './src/onshape_connector/ReleasePanel';
        window.show = (data) => createRoot(document.getElementById('root')).render(
          <QueryClientProvider client={new QueryClient()}>
            <ReleasePanel initialData={data} scope={{documentId:'d',instanceType:'w',instanceId:'w',elementId:'e',elementType:'PARTSTUDIO'}} />
          </QueryClientProvider>);`,
    },
  });
  const data = {
    projectId: null as string | null,
    processes: [
      { id: "mill", name: "CNC Milling" },
      { id: "print", name: "3D Printing" },
    ],
    parts: [
      part("ONE"),
      part("TWO", { suggestion: open }),
      part("THREE", { suggestion: open }),
      part("HIDDEN", { isHidden: true }),
      part("BAD", {
        issues: [{ code: "x", severity: "error", message: "No material." }],
      }),
      part("DONE", {
        released: {
          cardId: "c",
          status: "Backlog",
          versionName: "V1",
          sameVersion: false,
        },
      }),
    ],
  };
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 340, height: 900 },
    });
    page.setDefaultTimeout(5000);
    const posts: any[] = [];
    const thumbs: string[] = [];
    await page.route("http://localhost:32198/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/thumb/")) {
        thumbs.push(path.slice(7));
        return route.fulfill({ status: 404 });
      }
      if (path === "/api/projects")
        return route.fulfill({
          json: { projects: [{ id: "p", name: "Intake", archived_at: null }] },
        });
      if (request.method() === "POST") {
        const body = request.postDataJSON();
        posts.push(body);
        return route.fulfill({
          json: {
            createdVersion: { id: "v", name: "V2" },
            results: body.parts.map(({ partId }: { partId: string }) =>
              partId === "THREE"
                ? { partId, error: "Changed in Onshape." }
                : { partId, cardId: partId }
            ),
          },
        });
      }
      if (path === "/api/onshape/release") return route.fulfill({ json: data });
      return route.fulfill({
        contentType: "text/html",
        body: '<div id="root"></div>',
      });
    });
    await page.goto("http://localhost:32198/");
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
    await page.evaluate((data) => (window as any).show(data), data);

    const releaseOne = page.getByRole("button", { name: "Release ONE" });
    await releaseOne.click();
    await expect(page.getByRole("alert")).toContainText("Pick a project");
    assert.equal(posts.length, 0);
    await page.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "Intake" }).click();
    await releaseOne.click();
    await expect.poll(() => posts.length).toBe(1);
    assert.deepEqual(posts[0].parts, [
      { partId: "ONE", quantity: 1, processIds: ["print"] },
    ]);
    assert.equal(posts[0].projectId, "p");

    // Parts without a suggestion can't be released until a process is picked.
    await expect(
      page.getByRole("button", { name: "Release TWO" })
    ).toBeDisabled();
    await page.getByLabel("Quantity of TWO").fill("");
    await page.getByLabel("Quantity of TWO").fill("6");
    await page.getByLabel("Select all").click();
    const releaseAll = page.getByRole("button", { name: "Release 3 parts" });
    await expect(releaseAll).toBeDisabled();
    await expect(
      page.getByText("Process for 2 parts without one")
    ).toBeVisible();
    await page
      .getByRole("button", { name: "CNC Milling", exact: true })
      .click();
    await releaseAll.click();
    await expect.poll(() => posts.length).toBe(2);
    assert.deepEqual(posts[1].parts, [
      { partId: "ONE", quantity: 1, processIds: ["print"] },
      { partId: "TWO", quantity: 6, processIds: ["mill"] },
      { partId: "THREE", quantity: 1, processIds: ["mill"] },
    ]);
    // Only the refused part stays selected, with its reason and its choices.
    await expect(page.getByText("Changed in Onshape.")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Release 1 part", exact: true })
    ).toBeEnabled();

    // Released parts stay folded, so their pictures cost nothing.
    assert.ok(!thumbs.includes("DONE"));
    await page
      .getByRole("button", { name: "Show already released (1)" })
      .click();
    await page.getByRole("button", { name: "Release again DONE" }).click();
    await expect.poll(() => posts.length).toBe(3);
    assert.equal(posts[2].parts[0].again, true);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      ),
      false
    );
  } finally {
    await browser.close();
  }
});
