import { createHash } from "node:crypto";
import { canonicalizeRecord, buildIdentityKey, stableStringify } from "../src/core/canonical";
import { getProfile } from "../src/core/profiles";
import type { CatalogRecord, ImportBatch, WorkspaceMeta } from "../src/core/types";
import {
  test,
  expect,
  DATABASE,
  ORIGIN,
  openApp,
  preview,
  apply,
  prompt,
  pack,
  snapshot,
  recordState,
} from "./helpers";

test("real historical v1 upgrades to v3 without rewriting catalog, batches, or meta @edge", async ({
  page,
  evidence,
}, info) => {
  const profile = getProfile("prompt-vault-prompt");
  const data = canonicalizeRecord(prompt("historical", "Historical migration record"), profile);
  const timestamp = "2026-08-01T00:00:00.000Z";
  const meta: WorkspaceMeta = {
    key: "workspace",
    revision: 7,
    createdAt: timestamp,
    updatedAt: timestamp,
    seeded: true,
  };
  const record: CatalogRecord = {
    id: "historical-record",
    profileId: profile.id,
    profileVersion: profile.version,
    recordType: profile.recordType,
    identityKey: buildIdentityKey(data, profile),
    displayName: String(data.title),
    data,
    evidence: [],
    fingerprint: createHash("sha256").update(stableStringify(data)).digest("hex"),
    verification: "reviewed",
    createdAt: timestamp,
    updatedAt: timestamp,
    batchId: "historical-batch",
  };
  const batch: ImportBatch = {
    id: "historical-batch",
    previewDigest: "a".repeat(64),
    profileId: profile.id,
    profileVersion: profile.version,
    source: { kind: "manual", verification: "unverified" },
    createdAt: timestamp,
    appliedAt: timestamp,
    workspaceRevisionBefore: 6,
    workspaceRevisionAfter: 7,
    operations: [{ kind: "add", recordId: record.id }],
    addedCount: 1,
    enrichedCount: 0,
    skippedCount: 0,
  };
  const extraMeta = { key: "historical-extension", note: "Preserve unrecognized v1 metadata exactly." };
  // This inert same-origin document runs before the current app opens. These are
  // the only raw database writes in the browser harness: the historical fixture.
  const fixtureUrl = ORIGIN + "/__test__/historical-v1";
  await page.route(fixtureUrl, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Historical fixture</title>" }),
  );
  await page.goto(fixtureUrl);
  const historical = await page.evaluate(
    async ({ name, meta, extraMeta, record, batch }) => {
      if ((await indexedDB.databases()).some((item) => item.name === name))
        throw new Error("Historical fixture requires a fresh context.");
      return new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          const catalog = db.createObjectStore("catalog", { keyPath: "id" });
          catalog.createIndex("by-profile", "profileId");
          catalog.createIndex("by-identity", "identityKey");
          catalog.createIndex("by-batch", "batchId");
          const batches = db.createObjectStore("batches", { keyPath: "id" });
          batches.createIndex("by-applied-at", "appliedAt");
          db.createObjectStore("meta", { keyPath: "key" });
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(["catalog", "batches", "meta"], "readwrite");
          tx.objectStore("catalog").add(record);
          tx.objectStore("batches").add(batch);
          tx.objectStore("meta").add(meta);
          tx.objectStore("meta").add(extraMeta);
          tx.oncomplete = () => {
            resolve({ version: db.version, stores: Array.from(db.objectStoreNames), meta, extraMeta, record, batch });
            db.close();
          };
          tx.onabort = () => {
            reject(tx.error);
            db.close();
          };
        };
      });
    },
    { name: DATABASE, meta, extraMeta, record, batch },
  );
  expect(historical).toMatchObject({ version: 1, stores: ["batches", "catalog", "meta"] });
  await info.attach("historical-v1-before-app-start", {
    body: JSON.stringify(historical, null, 2),
    contentType: "application/json",
  });
  await openApp(page, evidence, info);
  const upgraded = await recordState(page, info, "v1-to-v3-preserved", [7, 1, 1]);
  expect(upgraded.catalog).toEqual([record]);
  expect(upgraded.batches).toEqual([batch]);
  expect(upgraded.meta).toEqual(meta);
  expect(upgraded.previews).toEqual([]);
  expect(upgraded.receipts).toEqual([]);
  expect(upgraded.reviewSessions).toEqual([]);
  const layout = await page.evaluate(
    async (name) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(Array.from(db.objectStoreNames), "readonly");
          const meta = tx.objectStore("meta").getAll();
          const stores = Array.from(db.objectStoreNames).map((name) => {
            const store = tx.objectStore(name);
            return { name, keyPath: store.keyPath, indexes: Array.from(store.indexNames) };
          });
          tx.oncomplete = () => {
            resolve({ stores, meta: meta.result });
            db.close();
          };
          tx.onabort = () => {
            reject(tx.error);
            db.close();
          };
        };
      }),
    DATABASE,
  );
  expect(layout).toEqual({
    stores: [
      { name: "batches", keyPath: "id", indexes: ["by-applied-at"] },
      { name: "catalog", keyPath: "id", indexes: ["by-batch", "by-identity", "by-profile"] },
      { name: "meta", keyPath: "key", indexes: [] },
      { name: "previews", keyPath: "digest", indexes: [] },
      { name: "receipts", keyPath: "previewDigest", indexes: [] },
      { name: "reviewSessions", keyPath: "previewDigest", indexes: ["by-profile", "by-state", "by-updated-at"] },
    ],
    meta: [extraMeta, meta],
  });
  await info.attach("preserved-v1-layout-and-all-meta", {
    body: JSON.stringify(layout, null, 2),
    contentType: "application/json",
  });
  await page.reload();
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
  expect(await snapshot(page)).toEqual(upgraded);
  await preview(page, pack([prompt("after-migration", "Ocean archive navigation")]));
  await apply(page);
  const after = await recordState(page, info, "normal-operation-after-migration", [8, 2, 2]);
  expect(after.catalog).toContainEqual(record);
  expect(after.batches).toContainEqual(batch);
  expect(after.receipts).toHaveLength(1);
  await page.reload();
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
  expect(await snapshot(page)).toEqual(after);
});
