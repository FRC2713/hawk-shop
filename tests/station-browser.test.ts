import assert from "node:assert/strict";

import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

async function stationFixture(machineId: string | null = "b") {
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
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import Station from './src/components/islands/Station';
      createRoot(document.getElementById('root')).render(<Station machineId={${JSON.stringify(machineId)}} />);
    `,
    },
  });
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
  });
  await page.clock.install();
  // The browser EventSource boundary can deliver events without a live server.
  await page.addInitScript({
    content: `
    class FixtureEventSource extends EventTarget {
      constructor() {
        super();
        window.addEventListener("fixture-station-change", () => this.dispatchEvent(new Event("change")));
      }
      close() {}
    }
    Object.defineProperty(window, "EventSource", { value: FixtureEventSource });
  `,
  });
  const machines = [
    {
      id: "z",
      name: "Zulu printer",
      machine_status: "needs-maintenance",
      maintenance_note: "Heater cable broken",
      current_parts: [],
      processes: [{ id: "printing" }],
    },
    {
      id: "a",
      name: "Alpha printer",
      machine_status: "running",
      current_parts: [{ id: "part", title: "Wheel plate" }],
      processes: [{ id: "printing" }],
      documentation_url: "https://example.com/sop",
    },
    {
      id: "b",
      name: "Beta printer",
      machine_status: "idle",
      current_parts: [],
      processes: [{ id: "printing" }],
    },
    {
      id: "mill",
      name: "Mill",
      machine_status: "idle",
      current_parts: [],
      processes: [{ id: "milling" }],
    },
  ];
  const cards = Array.from({ length: 5 }, (_, i) => ({
    id: String(i),
    title: "Bracket " + i,
    column_id: "backlog",
    machine_id: "b",
    quantity_to_make: i + 1,
    date_created: "2026-01-01",
    queue_position: i,
  }));
  await page.route("http://localhost:32198/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/equipment")
      return route.fulfill({ json: { equipment: machines } });
    if (path === "/api/kanban/cards") return route.fulfill({ json: { cards } });
    if (path.endsWith("/work")) return route.fulfill({ json: {} });
    if (path.endsWith("/checkins"))
      return route.fulfill({ json: { members: [] } });
    if (path.endsWith("/columns"))
      return route.fulfill({
        json: [
          { id: "backlog", title: "Backlog" },
          { id: "paused", title: "Blocked" },
        ],
      });
    return route.fulfill({
      contentType: "text/html",
      body: '<div id="root"></div>',
    });
  });
  await page.goto(`http://localhost:32198/station/${machineId ?? ""}`);
  await page.addStyleTag({
    content: readFileSync(
      globSync("dist/client/_astro/AppLayout.*.css")[0],
      "utf8"
    ),
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return {
    browser,
    page,
    machines,
    cards,
  };
}
test("a single queue shows all assigned parts, supports custom Blocked and recovers missed changes", async () => {
  const { browser, page, cards, machines } = await stationFixture();
  try {
    await expect(page.getByRole("listitem")).toHaveCount(5);
    await expect(page.getByRole("button", { name: /claim/i })).toHaveCount(0);
    await expect(page.getByRole("combobox")).toHaveCount(0);
    const request = page.waitForRequest((r) => r.url().endsWith("/work"));
    await page.getByRole("button", { name: "Block · Bracket 0" }).click();
    assert.equal((await request).postDataJSON().status, "paused");
    cards[0].title = "Updated bracket";
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-station-change"))
    );
    await page.clock.runFor(100);
    await expect(page.getByText("Updated bracket")).toBeVisible();
    machines[2].machine_status = "needs-maintenance";
    await page.clock.runFor(180000);
    await expect(page.getByText(/Do not use/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Add work" })).toHaveCount(0);
    machines.splice(2, 1);
    await page.clock.runFor(180000);
    await expect(page.getByRole("alert")).toContainText("Station not found");
  } finally {
    await browser.close();
  }
});
test("station entry lists equipment and offers recovery for an unknown station", async () => {
  const { browser, page } = await stationFixture(null);
  try {
    await expect(
      page.getByRole("navigation", { name: "Stations", exact: true })
    ).toBeVisible();
    await expect(page.getByRole("navigation").getByRole("link")).toHaveCount(4);
    await page.setViewportSize({ width: 375, height: 720 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      375
    );
    await page.getByRole("link", { name: /^Mill / }).click();
    await expect(page).toHaveURL("http://localhost:32198/station/mill");
  } finally {
    await browser.close();
  }
  const invalid = await stationFixture("missing");
  try {
    await expect(invalid.page.getByRole("alert")).toContainText(
      "Station not found"
    );

    await expect(
      invalid.page.getByRole("link", { name: /^Alpha printer/ })
    ).toBeVisible();
  } finally {
    await invalid.browser.close();
  }
});

test("empty equipment list offers setup instead of process links", async () => {
  const { browser, page, machines } = await stationFixture(null);
  try {
    machines.splice(0);
    await page.clock.runFor(180000);
    await expect(
      page.getByRole("link", { name: "Add equipment" })
    ).toHaveAttribute("href", "/equipment/new");
    await expect(page.locator('a[href^="/station/"]')).toHaveCount(0);
  } finally {
    await browser.close();
  }
});

test("build references expose instructions and CAD without leaving the station", async () => {
  const { browser, page } = await stationFixture();
  try {
    await page.route("**/api/kanban/cards/4", (route) =>
      route.fulfill({
        json: {
          card: {
            id: "4",
            title: "Bracket 4",
            quantity_to_make: 5,
            content: "Deburr all edges.\nCheck fit before assembly.",
            created_by: "alice",
            assignee: null,
            due_date: "2026-12-01",
            project: { name: "Intake" },
            processes: [{ name: "3D Printing" }],
            image_url: "/api/files/example.png",
            onshape_document_id: "document",
            onshape_instance_type: "v",
            onshape_instance_id: "version",
            onshape_element_id: "studio",
            onshape_version_id: "released",
            onshape_version_name: "Build release 2",
            onshape_material: "Aluminum 6061",
            review_notes: [
              {
                id: "review",
                text: "Hole spacing needs correction",
                author_name: "Mentor",
              },
            ],
            release_issues: [
              {
                code: "test",
                message: "Check drawing",
                fix: "Confirm tolerances with submitter",
              },
            ],
            status_history: [],
          },
        },
      })
    );
    await page.route("**/api/onshape/thumbnail?*", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="white"/></svg>',
      })
    );
    await page.route("**/api/users/alice", (route) =>
      route.fulfill({ json: { onshape_user_id: "alice", name: "Alice" } })
    );
    const trigger = page.getByRole("button", {
      name: "Build details for Bracket 4",
    });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Bracket 4", exact: true });
    for (const text of [
      "Deburr all edges.",
      "Check fit before assembly.",
      "Aluminum 6061",
      "Build release 2",
      "Intake",
      "Alice",
      "Hole spacing needs correction",
      "Confirm tolerances with submitter",
    ])
      await expect(dialog).toContainText(text);
    await expect(
      dialog.getByRole("link", { name: "Open in Onshape" })
    ).toHaveAttribute(
      "href",
      "https://cad.onshape.com/documents/document/v/released/e/studio"
    );
    await expect(
      dialog.getByRole("link", { name: "Full card & history" })
    ).toHaveAttribute("href", "/parts/4");
    await dialog.getByRole("button", { name: "Enlarge image" }).click();
    await expect(
      dialog.getByRole("button", { name: "Reduce image" })
    ).toHaveAttribute("aria-expanded", "true");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      1280
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL("http://localhost:32198/station/b");
  } finally {
    await browser.close();
  }
});

test("build reference handles missing images, absent notes and detail errors", async () => {
  const { browser, page, cards, machines } = await stationFixture();
  try {
    machines[2].documentation_url = "https://example.com/sop";
    cards[0].column_id = "in-progress";
    Object.assign(cards[0], { content: "Use the fine nozzle" });
    await page.clock.runFor(180000);
    const row = page.getByRole("listitem").filter({ hasText: "Bracket 0" });
    await expect(row).toContainText("Use the fine nozzle");
    await expect(row).toContainText("No image available");
    await page.route("**/api/kanban/cards/1", (route) =>
      route.fulfill({
        json: { card: { ...cards[1], status_history: [] } },
      })
    );
    await page
      .getByRole("button", { name: "Build details for Bracket 1" })
      .click();
    const dialog = page.getByRole("dialog", { name: "Bracket 1", exact: true });
    await expect(dialog).toContainText("No image available");
    await expect(dialog).toContainText("No submitter notes.");
    await expect(dialog).toContainText("No Onshape model linked.");
    await expect(
      dialog.getByRole("link", { name: "Open SOP" })
    ).toHaveAttribute("href", "https://example.com/sop");
    await dialog.getByRole("button", { name: "Back to station" }).click();
    await page.route("**/api/kanban/cards/2", (route) =>
      route.fulfill({ status: 404, json: { error: "Part was deleted" } })
    );
    await page
      .getByRole("button", { name: "Build details for Bracket 2" })
      .click();
    await expect(page.getByRole("dialog")).toContainText("Part was deleted");
    await page.getByRole("button", { name: "Back to station" }).click();
  } finally {
    await browser.close();
  }
});
