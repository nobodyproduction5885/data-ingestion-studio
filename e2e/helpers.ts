import { test as base, expect, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import type { ApplyReceipt, PersistedPreviewSnapshot } from "../src/core/review-contract";
import type { ReviewSession } from "../src/core/review-session";
import type { CatalogRecord, ImportBatch, InfusionPack, WorkspaceMeta } from "../src/core/types";
import { isEdgeDownloadHubConsole } from "./console-evidence";

export const ORIGIN = "http://127.0.0.1:4177";
export const DATABASE = "nw-llm-data-infusion-studio";
export const MULTILINE =
  "First paragraph with  deliberate spacing.\r\n\r\nExample:\r\n    if ready:\r\n        run()\r\n\r\nFinal paragraph.\r\n";
export const LF_MULTILINE = MULTILINE.replace(/\r\n/g, "\n");
export const EVIDENCE = [
  {
    provider: "Synthetic fixture",
    url: "https://example.invalid/inert-source",
    retrievedAt: "2026-08-01T12:30:00.000Z",
  },
];

interface Observation {
  type: string;
  mode?: string;
  stores?: string[];
  message?: string;
}
interface BrowserEvidence {
  browser: string;
  version: string;
  requests: Array<{ method: string; url: string; resource: string }>;
  responses: Array<{ status: number; url: string }>;
  browserInternalRequests: Array<{ method: string; url: string; resource: string }>;
  failedRequests: Array<{ url: string; error: string | null }>;
  console: Array<{ level: string; text: string }>;
  browserInternalConsole: Array<{ level: string; text: string; pageUrl: string; sourceUrl: string }>;
  pageErrors: string[];
  webSockets: string[];
  observations: Observation[];
  pageIdentities: unknown[];
}

export const test = base.extend<{ evidence: BrowserEvidence }>({
  evidence: [
    async ({ context, browser, browserName }, use, info) => {
      const evidence: BrowserEvidence = {
        browser: browserName,
        version: browser.version(),
        requests: [],
        responses: [],
        browserInternalRequests: [],
        failedRequests: [],
        console: [],
        browserInternalConsole: [],
        pageErrors: [],
        webSockets: [],
        observations: [],
        pageIdentities: [],
      };
      context.on("request", (request) => {
        const entry = { method: request.method(), url: request.url(), resource: request.resourceType() };
        // Edge opens its own privileged download UI. Retain it separately; never exempt HTTP(S).
        const browserInternal =
          info.project.name === "edge" && /^edge:\/\/(downloads-hub|resources|fileicon)\//.test(entry.url);
        (browserInternal ? evidence.browserInternalRequests : evidence.requests).push(entry);
      });
      context.on("response", (response) => evidence.responses.push({ status: response.status(), url: response.url() }));
      context.on("requestfailed", (request) =>
        evidence.failedRequests.push({ url: request.url(), error: request.failure()?.errorText ?? null }),
      );
      context.on("page", (page) => {
        page.on("websocket", (socket) => evidence.webSockets.push(socket.url()));
        page.on("pageerror", (error) => evidence.pageErrors.push(error.toString()));
        page.on("console", (message) => {
          const text = message.text();
          if (text.startsWith("__infusion_observation__")) {
            evidence.observations.push(JSON.parse(text.slice("__infusion_observation__".length)));
          } else if (["warning", "error"].includes(message.type())) {
            const pageUrl = page.url();
            const sourceUrl = message.location().url;
            if (isEdgeDownloadHubConsole(info.project.name, pageUrl, sourceUrl)) {
              // Edge's privileged downloads-hub is not our application.
              // Preserve its diagnostics separately; never suppress app-origin warnings.
              evidence.browserInternalConsole.push({ level: message.type(), text, pageUrl, sourceUrl });
            } else {
              evidence.console.push({ level: message.type(), text });
            }
          }
        });
      });
      await context.addInitScript(() => {
        const record = (event: unknown) => console.debug("__infusion_observation__" + JSON.stringify(event));
        window.addEventListener("unhandledrejection", (event) =>
          record({ type: "unhandledrejection", message: String(event.reason) }),
        );
        // Observe native completion/abort events only; no writes, fault injection, or error suppression.
        const transaction = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function (...args: Parameters<typeof transaction>) {
          const tx = transaction.apply(this, args);
          for (const type of ["complete", "abort"]) {
            tx.addEventListener(type, () => record({ type, mode: tx.mode, stores: Array.from(tx.objectStoreNames) }));
          }
          return tx;
        };
      });
      await use(evidence);
      if (info.status !== info.expectedStatus) {
        for (const [index, page] of context.pages().entries()) {
          if (new URL(page.url()).origin === ORIGIN) {
            const path = info.outputPath("application-failure-" + index + ".png");
            await page.screenshot({ path });
            await info.attach("application-failure-" + index, { path, contentType: "image/png" });
          }
        }
      }
      await info.attach("browser-evidence", {
        body: JSON.stringify(evidence, null, 2),
        contentType: "application/json",
      });
      expect(
        evidence.requests.filter((request) => new URL(request.url).origin !== ORIGIN),
        "unexpected outbound requests",
      ).toEqual([]);
      expect(
        evidence.responses.filter((response) => response.status >= 400),
        "failed resources",
      ).toEqual([]);
      expect(evidence.failedRequests).toEqual([]);
      expect(evidence.console).toEqual([]);
      expect(evidence.pageErrors).toEqual([]);
      expect(evidence.webSockets).toEqual([]);
      expect(evidence.observations.filter((event) => event.type === "unhandledrejection")).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export async function openApp(page: Page, evidence: BrowserEvidence, info: TestInfo) {
  await page.goto(ORIGIN);
  expect(new URL(page.url()).origin).toBe(ORIGIN);
  await expect(page).toHaveTitle("Data Ingestion Studio");
  await expect(page.getByRole("heading", { name: "Import workspace", exact: true })).toBeVisible();
  await expect(page.getByLabel("Target profile")).toBeVisible();
  await expect(page.getByLabel("Candidate payload")).toBeVisible();
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
  const product = await page.evaluate(async () => {
    const ua = navigator as Navigator & {
      userAgentData?: { getHighEntropyValues: (hints: string[]) => Promise<unknown> };
    };
    return {
      userAgent: navigator.userAgent,
      brands: await ua.userAgentData?.getHighEntropyValues(["fullVersionList"]),
      width: innerWidth,
      height: innerHeight,
    };
  });
  if (info.project.name === "edge") expect(product.userAgent).toMatch(/Edg\//);
  evidence.pageIdentities.push({ origin: new URL(page.url()).origin, title: await page.title(), ...product });
}

export async function navigate(page: Page, name: string) {
  if (await page.getByRole("button", { name: "Open navigation", exact: true }).isVisible()) {
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  }
  await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("button", { name, exact: true }).click();
  if (await page.getByRole("button", { name: "Open navigation", exact: true }).isVisible()) {
    await expect(page.locator(".sidebar")).not.toBeInViewport();
  }
}

export function prompt(slug: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    namespace: "browser-fixture",
    slug,
    title,
    body: "Describe the reusable reference workflow with explicit inputs and a clear expected result.",
    ...extra,
  };
}

export function pack(records: Record<string, unknown>[], profile = "prompt-vault-prompt"): InfusionPack {
  return {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: {
      app: profile === "knowledge-article" ? "app-knowledge-base" : "app-prompt-vault",
      profile,
      profileVersion: "1.0",
    },
    source: { kind: "manual", verification: "official" },
    records: records.map((data) => ({
      recordType: profile === "knowledge-article" ? "knowledge-article" : "prompt",
      data,
      evidence: EVIDENCE,
    })),
  };
}

export async function preview(page: Page, input: InfusionPack) {
  await navigate(page, "Import workspace");
  await page.getByLabel("Target profile").selectOption(input.target.profile);
  await page.getByLabel("Candidate payload").fill(JSON.stringify(input));
  await page.getByRole("button", { name: "Build preview", exact: true }).click();
  await expect(page.locator(".preview-workspace")).toBeVisible();
  await expect(page.getByRole("button", { name: "Build preview", exact: true })).toBeEnabled();
}

export async function apply(page: Page) {
  await page.getByRole("button", { name: "Apply to Studio catalog", exact: true }).click();
  await expect(page.locator(".notice-message")).toContainText("Applied");
  await expect(page.locator(".preview-workspace")).toHaveCount(0);
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
}

export async function selectCandidate(page: Page, title: string, selected: boolean) {
  const control = page.getByRole("checkbox", { name: "Select " + title, exact: true });
  if ((await control.isChecked()) !== selected) await control.click();
  // React renders only selection accepted by asynchronous storage. Wait for
  // that state instead of the immediate native check()/uncheck() postcondition.
  await expect(control).toBeChecked({ checked: selected });
  await expect(control).toBeEnabled();
}

export interface Snapshot {
  database: string;
  version: number;
  stores: string[];
  catalog: CatalogRecord[];
  batches: ImportBatch[];
  meta: WorkspaceMeta;
  previews: PersistedPreviewSnapshot[];
  receipts: ApplyReceipt[];
  reviewSessions: ReviewSession[];
}

export async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(async (name) => {
    // The app creates the database. Evidence always uses one readonly transaction.
    const databases = await indexedDB.databases();
    if (!databases.some((db) => db.name === name)) throw new Error("Application database has not been initialized.");
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(["catalog", "batches", "meta", "previews", "receipts", "reviewSessions"], "readonly");
        const catalog = tx.objectStore("catalog").getAll();
        const batches = tx.objectStore("batches").getAll();
        const meta = tx.objectStore("meta").get("workspace");
        const previews = tx.objectStore("previews").getAll();
        const receipts = tx.objectStore("receipts").getAll();
        const reviewSessions = tx.objectStore("reviewSessions").getAll();
        tx.oncomplete = () => {
          resolve({
            database: db.name,
            version: db.version,
            stores: Array.from(db.objectStoreNames),
            catalog: catalog.result,
            batches: batches.result,
            meta: meta.result,
            previews: previews.result,
            receipts: receipts.result,
            reviewSessions: reviewSessions.result,
          });
          db.close();
        };
        tx.onabort = () => {
          reject(tx.error);
          db.close();
        };
      };
    });
  }, DATABASE);
}

export async function recordState(page: Page, info: TestInfo, label: string, expected: [number, number, number]) {
  const state = await snapshot(page);
  expect(state.database).toBe(DATABASE);
  expect(state.version).toBe(3);
  expect(state.stores).toEqual(["batches", "catalog", "meta", "previews", "receipts", "reviewSessions"]);
  expect([state.meta.revision, state.catalog.length, state.batches.length], label).toEqual(expected);
  await info.attach(label, { body: JSON.stringify(state, null, 2), contentType: "application/json" });
  return state;
}

export async function reset(page: Page, demo = false, accept = true) {
  await navigate(page, "Backup & settings");
  const before = await snapshot(page);
  const dialogHandled = new Promise<string>((resolve, reject) => {
    page.once("dialog", async (dialog) => {
      try {
        expect(dialog.type()).toBe("confirm");
        const message = dialog.message();
        await (accept ? dialog.accept() : dialog.dismiss());
        resolve(message);
      } catch (error) {
        reject(error);
      }
    });
  });
  await page.getByRole("button", { name: demo ? "Reset with demo data" : "Reset to empty", exact: true }).click();
  const message = await dialogHandled;
  expect(message).toContain(demo ? "demonstration data" : "delete every local record and batch");
  if (accept) {
    await expect(page.locator(".notice-message")).toContainText(demo ? "demonstration records" : "empty catalog");
    await expect.poll(async () => (await snapshot(page)).meta.revision).toBe(before.meta.revision + 1);
  } else {
    expect(await snapshot(page)).toEqual(before);
  }
}

export async function undoAt(page: Page, index: number) {
  await navigate(page, "Batch history");
  await page.locator(".batch-list > button").nth(index).click();
  await page.getByRole("button", { name: "Undo safely", exact: true }).click();
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
}

export async function sharedPage(context: BrowserContext, evidence: BrowserEvidence, info: TestInfo) {
  const page = await context.newPage();
  await openApp(page, evidence, info);
  return page;
}

// Preview construction now writes only durable review state. These assertions
// retain exact equality of every pre-existing store and receipt, and separately
// prove the only change is one newly persisted active review.
export async function expectPreviewOnly(page: Page, before: Snapshot, count: number) {
  const after = await snapshot(page);
  expect({ ...after, previews: before.previews, reviewSessions: before.reviewSessions }).toEqual(before);
  expect(after.previews).toHaveLength(before.previews.length + count);
  expect(after.reviewSessions).toHaveLength(before.reviewSessions.length + count);
  for (const existing of before.reviewSessions) expect(after.reviewSessions).toContainEqual(existing);
  for (const existing of before.previews) expect(after.previews).toContainEqual(existing);
  for (const added of after.previews.filter((item) => !before.previews.some((old) => old.digest === item.digest))) {
    expect(added.state).toBe("active");
    expect(added.expiresAt).toBeUndefined();
  }
}
