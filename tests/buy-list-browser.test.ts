import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import type { BuyListItem } from "../src/lib/buyList";

const item = (id: string, extra: Partial<BuyListItem> = {}): BuyListItem => ({
  id,
  project: { id: "climber", name: "Climber" },
  name: id,
  part_number: null,
  vendor: "WCP",
  product_url: null,
  hawk_cad_url: null,
  quantity: 2,
  notes: null,
  status: "needed",
  added_by: "Avery",
  created_at: "2026-12-29T00:00:00.000Z",
  updated_at: "2026-12-29T00:00:00.000Z",
  ...extra,
});

test("members add, count, order and filter what to buy", async () => {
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
        import { BuyListClient } from './src/components/app/buy-list-client';
        import { Toaster } from './src/components/ui/sonner';
        createRoot(document.getElementById('root')).render(
          <QueryClientProvider client={new QueryClient()}>
            <BuyListClient /><Toaster />
          </QueryClientProvider>);`,
    },
  });
  let items = [
    item("Bearing", {
      hawk_cad_url: "https://cad.example.org/models/1",
      part_number: "WCP-0776",
    }),
    item("Belt", { project: { id: "intake", name: "Intake" } }),
    item("Motor", { status: "ordered" }),
  ];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    page.setDefaultTimeout(5000);
    const sent: unknown[] = [];
    await page.route("http://localhost:32219/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/api/projects")
        return route.fulfill({
          json: {
            projects: [
              { id: "climber", name: "Climber", archived_at: null },
              { id: "intake", name: "Intake", archived_at: null },
            ],
          },
        });
      if (path.startsWith("/api/buy-list")) {
        const id = path.split("/")[3];
        if (request.method() === "GET")
          return route.fulfill({ json: { items } });
        if (request.method() === "DELETE") {
          items = items.filter((i) => i.id !== id);
          return route.fulfill({ json: { success: true } });
        }
        const body = request.postDataJSON();
        sent.push(body);
        if (request.method() === "POST" && body.name === "Bearing")
          return route.fulfill({
            status: 409,
            json: { error: "Already on the list: 2 × Bearing." },
          });
        if (id) items = items.map((i) => (i.id === id ? { ...i, ...body } : i));
        else items = [...items, item(body.name, { quantity: body.quantity })];
        return route.fulfill({
          json: { item: items.find((i) => i.id === (id ?? body.name)) },
        });
      }
      return route.fulfill({
        contentType: "text/html",
        body: '<div id="root"></div>',
      });
    });
    await page.goto("http://localhost:32219/buy-list");
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text });

    const needed = page.getByRole("region", { name: /Needed/ });
    const ordered = page.getByRole("region", { name: /Ordered/ });
    await expect(needed.getByRole("listitem")).toHaveCount(2);
    await expect(
      needed.getByRole("link", { name: /Hawk CAD/ })
    ).toHaveAttribute("href", "https://cad.example.org/models/1");

    await page.getByLabel("Quantity of Bearing").fill("8");
    await page.getByLabel("Quantity of Bearing").press("Enter");
    await expect.poll(() => sent.at(-1)).toEqual({ quantity: 8 });
    // An empty box puts the saved number back.
    await expect(page.getByLabel("Quantity of Bearing")).toHaveValue("8");
    await page.getByLabel("Quantity of Bearing").fill("");
    await page.getByLabel("Quantity of Bearing").blur();
    await expect(page.getByLabel("Quantity of Bearing")).toHaveValue("8");
    assert.equal(sent.length, 1);

    await page.getByRole("button", { name: "Mark ordered: Bearing" }).click();
    await expect(ordered.getByText("Bearing")).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(needed.getByText("Bearing")).toBeVisible();

    await page.getByRole("combobox", { name: "Filter by project" }).click();
    await page.getByRole("option", { name: "Intake" }).click();
    await expect(page.getByRole("listitem")).toHaveCount(1);
    assert.match(page.url(), /\?project=intake$/);

    await page.getByRole("button", { name: "Add item" }).click();
    // The filtered project is already chosen.
    await expect(
      page.getByRole("combobox", { name: "Project", exact: true })
    ).toHaveText("Intake");
    const name = page.getByLabel("Name", { exact: true });
    await name.fill("Bearing");
    await page.getByRole("button", { name: "Add to buy list" }).click();
    await expect(page.getByRole("alert")).toContainText("Already on the list");
    await name.fill("Chain");
    await page.getByLabel("Quantity", { exact: true }).fill("3");
    await page.getByRole("button", { name: "Add to buy list" }).click();
    await expect(name).toHaveValue("");
    assert.deepEqual(sent.at(-1), {
      project_id: "intake",
      name: "Chain",
      quantity: 3,
      part_number: "",
      vendor: "",
      product_url: "",
    });

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove Belt" }).click();
    await expect(
      page.getByText("Nothing on the buy list for this project.")
    ).toBeVisible();
  } finally {
    await browser.close();
  }
});
