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
