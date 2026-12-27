import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { relative, isAbsolute } from "node:path";
import type { WorkspaceBackup } from "../src/core/backup-v2";
import {
  test,
  expect,
  openApp,
  navigate,
  preview,
  apply,
  reset,
  undoAt,
  pack,
  prompt,
  snapshot,
  recordState,
  sharedPage,
  MULTILINE,
  LF_MULTILINE,
} from "./helpers";

test("shared-context stale rejection refreshes and recovers without reload @edge", async ({
  page,
  context,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  const other = await sharedPage(context, evidence, info);
  expect(other.context()).toBe(page.context());
  await recordState(page, info, "both-pages-initialized", [2, 0, 0]);
  expect(await snapshot(other)).toEqual(await snapshot(page));
  let navigations = 0;
  other.on("framenavigated", (frame) => {
    if (frame === other.mainFrame()) navigations += 1;
  });
  await preview(page, pack([prompt("mapping", "Mapping compiler instructions")]));
  const second = pack([prompt("ocean", "Ocean archive synopsis")]);
  await preview(other, second);
  await expect(page.locator(".summary-total")).toContainText("workspace r2");
  await expect(other.locator(".summary-total")).toContainText("workspace r2");
  await apply(page);
  const afterA = await recordState(page, info, "A-applied", [3, 1, 1]);
  await other.getByRole("button", { name: "Apply to Studio catalog" }).click();
  await expect(other.locator(".error-message")).toContainText(
    "Preview is stale. Expected workspace revision 2, current revision is 3.",
  );
  await expect(other.locator(".preview-workspace")).toHaveCount(0);
  await expect(other.locator(".workspace-facts")).toHaveText("1records1batchesr3revision");
  expect(await snapshot(other)).toEqual(afterA);
  await recordState(other, info, "B-rejected-and-refreshed", [3, 1, 1]);
  await preview(other, second);
  await expect(other.locator(".summary-total")).toContainText("workspace r3");
  await apply(other);
  await recordState(other, info, "B-regenerated-and-applied", [4, 2, 2]);
  expect(navigations, "page B recovered without reload or navigation").toBe(0);
});

test("guarded undo aborts partial writes without leaking a rejection @edge", async ({ page, evidence }, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  const protectedRecord = prompt("guarded", "Protected reference workflow");
  // Reverse undo first deletes the sibling, then hits the changed-record guard.
  await preview(page, pack([protectedRecord, prompt("sibling", "Ocean atlas navigation")]));
  await apply(page);
  await recordState(page, info, "original-two-record-batch", [3, 2, 1]);
  await preview(page, pack([{ ...protectedRecord, category: "Synthetic category" }]));
  await apply(page);
  await recordState(page, info, "earlier-enrichment", [4, 2, 2]);
  await preview(page, pack([{ ...protectedRecord, notes: "Later work must survive guarded undo." }]));
  await apply(page);
  const before = await recordState(page, info, "later-enrichment", [5, 2, 3]);
  for (const index of [1, 2]) {
    await undoAt(page, index);
    await expect(page.locator(".error-message")).toContainText(
      "changed after this batch; undo would discard later work.",
    );
    expect(await snapshot(page)).toEqual(before);
  }
  await expect
    .poll(() => evidence.observations.filter((event) => event.type === "abort" && event.mode === "readwrite").length)
    .toBe(2);
  await recordState(page, info, "guarded-undo-no-partial-write", [5, 2, 3]);
  expect(before.catalog.find((record) => record.data.slug === "guarded")?.data.notes).toBe(
    "Later work must survive guarded undo.",
  );
  await undoAt(page, 0);
  await expect(page.locator(".notice-message")).toContainText("safely undone");
  const safe = await recordState(page, info, "subsequent-safe-undo", [6, 2, 3]);
  expect(safe.batches.filter((batch) => batch.undoneAt)).toHaveLength(1);
  expect(safe.catalog.find((record) => record.data.slug === "guarded")?.data.notes).toBeUndefined();
  expect(safe.catalog.find((record) => record.data.slug === "guarded")?.data.category).toBe("Synthetic category");
  await page.reload();
  expect(await recordState(page, info, "guarded-state-reopened", [6, 2, 3])).toEqual(safe);
});

test("nonempty download round-trip preserves multiline content and validates before confirmation @edge", async ({
  page,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  const multiline = prompt("multiline", "  Multiline   prompt  ", {
    namespace: "  browser-fixture  ",
    body: MULTILINE,
  });
  await preview(page, pack([prompt("normal", "Ordinary reference workflow"), multiline]));
  await apply(page);
  const added = await recordState(page, info, "normal-and-multiline-added", [3, 2, 1]);
  expect(added.catalog.find((record) => record.data.slug === "multiline")?.data).toMatchObject({
    namespace: "browser-fixture",
    title: "Multiline prompt",
    body: LF_MULTILINE,
  });
  await preview(page, pack([{ ...multiline, category: "  Reference   examples  " }]));
  await apply(page);
  await recordState(page, info, "missing-field-enrichment", [4, 2, 2]);
  await preview(
    page,
    pack(
      [
        {
          namespace: "browser-fixture",
          slug: "article",
          title: "Knowledge article formatting",
          summary: "A synthetic reference article with deliberately meaningful paragraph and code formatting.",
          content: MULTILINE,
          tags: ["reference"],
          section: "Examples",
          language: "en",
        },
      ],
      "knowledge-article",
    ),
  );
  await apply(page);
  await recordState(page, info, "article-added", [5, 3, 3]);
  await preview(page, pack([prompt("temporary", "Disposable lunar checklist")]));
  await apply(page);
  await recordState(page, info, "temporary-record-added", [6, 4, 4]);
  await undoAt(page, 0);
  await expect(page.locator(".notice-message")).toContainText("safely undone");
  const before = await recordState(page, info, "pre-export", [7, 3, 4]);
  expect(before.batches.filter((batch) => batch.undoneAt)).toHaveLength(1);
  expect(before.catalog.every((record) => record.verification === "unverified")).toBe(true);
  expect(before.catalog.find((record) => record.data.slug === "multiline")?.data.category).toBe("Reference examples");
  expect(before.catalog.find((record) => record.data.slug === "article")?.data.content).toBe(LF_MULTILINE);
  await page.reload();
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
  expect(await recordState(page, info, "pre-export-reloaded", [7, 3, 4])).toEqual(before);
  await navigate(page, "Backup & settings");
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export workspace", exact: true }).click();
  const download = await downloadEvent;
  try {
    expect(download.suggestedFilename()).toMatch(/^data-ingestion-studio-backup-v2-.*\.json$/);
    const path = await download.path();
    expect(path).not.toBeNull();
    const relativePath = relative(process.cwd(), path!);
    expect(relativePath.startsWith("..") || isAbsolute(relativePath), "download stays outside worktree").toBe(true);
    const bytes = await readFile(path!);
    const backup = JSON.parse(bytes.toString("utf8")) as WorkspaceBackup;
    expect(backup.schemaVersion).toBe("2.0");
    if (backup.schemaVersion !== "2.0") throw new Error("Expected a v2 review-preserving backup.");
    expect(backup.manifest.members.catalog.count).toBe(before.catalog.length);
    expect(backup.manifest.members.previews.count).toBe(before.previews.length);
    expect(backup.meta).toEqual(before.meta);
    const byId = <T extends { id: string }>(records: T[]) => [...records].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(backup.catalog)).toEqual(byId(before.catalog));
    expect(byId(backup.batches)).toEqual(byId(before.batches));
    await info.attach("actual-download", {
      body: JSON.stringify(
        {
          suggestedFilename: download.suggestedFilename(),
          temporaryPath: path,
          bytes: (await stat(path!)).size,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          exportedRevision: backup.meta.revision,
          catalogCount: backup.catalog.length,
          batchCount: backup.batches.length,
          identitiesAndFingerprints: backup.catalog.map((record) => ({
            identity: record.identityKey,
            fingerprint: record.fingerprint,
          })),
        },
        null,
        2,
      ),
      contentType: "application/json",
    });

    let invalidDialogs = 0;
    const rejectUnexpectedDialog = async (dialog: import("@playwright/test").Dialog) => {
      invalidDialogs += 1;
      await dialog.dismiss();
    };
    page.on("dialog", rejectUnexpectedDialog);
    const tampered = structuredClone(backup);
    tampered.catalog[0].fingerprint = "0".repeat(64);
    await page.locator('.settings-actions input[type="file"]').setInputFiles({
      name: "synthetic-tampered-backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(tampered)),
    });
    await expect(page.locator(".error-message")).toContainText("fingerprint");
    page.off("dialog", rejectUnexpectedDialog);
    expect(invalidDialogs, "validation fails before replacement confirmation").toBe(0);
    expect(await snapshot(page)).toEqual(before);
    await recordState(page, info, "invalid-backup-no-writes", [7, 3, 4]);

    const cancelEvent = page.waitForEvent("dialog");
    const cancelUpload = page.locator('.settings-actions input[type="file"]').setInputFiles(path!);
    const cancel = await cancelEvent;
    expect(cancel.type()).toBe("confirm");
    expect(cancel.message()).toContain("Records: 3 → 3; batches: 4 → 4");
    await cancel.dismiss();
    await cancelUpload;
    await expect(page.locator(".notice-message")).toContainText("restore cancelled");
    expect(await snapshot(page)).toEqual(before);
    await recordState(page, info, "valid-backup-cancel-no-writes", [7, 3, 4]);

    await reset(page);
    await recordState(page, info, "reset-before-restore", [8, 0, 0]);
    const transactionStart = evidence.observations.length;
    const acceptEvent = page.waitForEvent("dialog");
    const acceptUpload = page.locator('.settings-actions input[type="file"]').setInputFiles(path!);
    const accept = await acceptEvent;
    expect(accept.message()).toContain("Records: 0 → 3; batches: 0 → 4");
    await accept.accept();
    await acceptUpload;
    await expect(page.locator(".notice-message")).toContainText("Restored 3 catalog records");
    const restored = await recordState(page, info, "exact-download-restored", [9, 3, 4]);
    expect(restored.previews).toEqual(before.previews);
    expect(restored.receipts).toEqual(before.receipts);
    expect(restored.reviewSessions).toEqual(before.reviewSessions);
    expect(restored.catalog).toEqual(before.catalog);
    expect(restored.batches).toEqual(before.batches);
    expect(restored.meta.revision).toBeGreaterThan(backup.meta.revision);
    expect(
      evidence.observations
        .slice(transactionStart)
        .filter(
          (event) =>
            event.type === "complete" &&
            event.mode === "readwrite" &&
            event.stores?.join(",") === "batches,catalog,meta,previews,receipts,reviewSessions",
        ),
    ).toHaveLength(1);
    await page.reload();
    await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
    expect(await recordState(page, info, "restored-reloaded", [9, 3, 4])).toEqual(restored);
  } finally {
    await download.delete();
    await info.attach("download-cleanup", {
      body: "Actual temporary backup deleted after evidence collection.",
      contentType: "text/plain",
    });
  }
});

test("native reset cancellation and demo/empty acceptance persist @edge", async ({ page, evidence }, info) => {
  await openApp(page, evidence, info);
  const initial = await recordState(page, info, "initial-demo", [1, 5, 0]);
  const identities = initial.catalog.map((record) => record.identityKey).sort();
  expect(new Set(identities).size).toBe(5);
  await reset(page, true, false);
  await reset(page, false, false);
  await recordState(page, info, "reset-cancellations", [1, 5, 0]);
  for (const revision of [2, 3]) {
    await reset(page, true);
    const demo = await recordState(page, info, "reset-demo-r" + revision, [revision, 5, 0]);
    expect(demo.catalog.map((record) => record.identityKey).sort()).toEqual(identities);
    expect(demo.catalog.every((record) => record.sample)).toBe(true);
    await page.reload();
    await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
    expect(await snapshot(page)).toEqual(demo);
  }
  await reset(page);
  const empty = await recordState(page, info, "reset-empty", [4, 0, 0]);
  await page.reload();
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
  expect(await recordState(page, info, "reset-empty-reloaded", [4, 0, 0])).toEqual(empty);
});
