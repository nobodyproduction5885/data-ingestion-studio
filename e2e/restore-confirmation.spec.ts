import { readFile } from "node:fs/promises";
import type { Dialog, Page } from "@playwright/test";
import type { WorkspaceBackupV2 } from "../src/core/backup-v2";
import { test, expect, openApp, navigate, preview, apply, reset, pack, prompt, snapshot, sharedPage } from "./helpers";
import { DRIVER } from "./review-helpers";

async function downloadV2(page: Page): Promise<WorkspaceBackupV2> {
  const event = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export workspace", exact: true }).click();
  const download = await event;
  try {
    const path = await download.path();
    expect(path).not.toBeNull();
    const backup = JSON.parse(await readFile(path!, "utf8")) as WorkspaceBackupV2;
    expect(backup.schemaVersion).toBe("2.0");
    return backup;
  } finally {
    await download.delete();
  }
}

test("altered v2 member digest rejects before restore confirmation without writes @edge", async ({
  page,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  await preview(page, pack([prompt("member-digest", "Synthetic digest rejection reference")]));
  await apply(page);
  const before = await snapshot(page);
  await navigate(page, "Backup & settings");
  const backup = await downloadV2(page);
  expect(backup.manifest.members.catalog.count).toBe(before.catalog.length);

  const altered = structuredClone(backup);
  const original = altered.manifest.members.catalog.sha256;
  altered.manifest.members.catalog.sha256 = original === "0".repeat(64) ? "1".repeat(64) : "0".repeat(64);
  let dialogs = 0;
  const rejectDialog = (dialog: Dialog) => {
    dialogs += 1;
    void dialog.dismiss();
  };
  page.on("dialog", rejectDialog);
  try {
    await page.locator('.settings-actions input[type="file"]').setInputFiles({
      name: "synthetic-member-digest-mismatch.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(altered)),
    });
    await expect(page.locator(".error-message")).toContainText("Invalid backup v2 manifest");
  } finally {
    page.off("dialog", rejectDialog);
  }

  expect(dialogs, "invalid manifest cannot reach destructive confirmation").toBe(0);
  expect(await snapshot(page)).toEqual(before);
  await info.attach("manifest-digest-no-write", {
    body: JSON.stringify({ original, altered: altered.manifest.members.catalog.sha256, dialogs }),
    contentType: "application/json",
  });
});

for (const mode of ["catalog-revision", "review-only"] as const) {
  test(
    mode + " change after restore inspection aborts without replacing another tab @edge",
    async ({ page, context, evidence }, info) => {
      await openApp(page, evidence, info);
      await reset(page);
      const other = await sharedPage(context, evidence, info);
      if (mode === "catalog-revision") {
        await preview(other, pack([prompt("revision-race", "Concurrent catalog revision reference")]));
      } else {
        await preview(page, pack([prompt("review-race", "Concurrent review selection reference")]));
      }
      const before = await snapshot(page);
      expect(before.reviewSessions.length).toBeGreaterThan(0);
      const session = before.reviewSessions[0];
      await navigate(page, "Backup & settings");
      const backup = await downloadV2(page);

      const pendingDialog = page.waitForEvent("dialog");
      const upload = page.locator('.settings-actions input[type="file"]').setInputFiles({
        name: "synthetic-restore-concurrency.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(backup)),
      });
      const dialog = await pendingDialog;
      expect(dialog.type()).toBe("confirm");
      expect(dialog.message()).toContain("Restore preview (no changes made)");
      expect(dialog.message()).toContain("Replace the local workspace atomically?");
      const observationStart = evidence.observations.length;
      try {
        if (mode === "catalog-revision") {
          await apply(other);
        } else {
          const updated = await other.evaluate(
            async ({ url, digest, revision }) => {
              const driver = (await import(url)) as typeof import("./storage-driver");
              return driver.updateReviewSelection(digest, [], revision);
            },
            { url: DRIVER, digest: session.previewDigest, revision: session.sessionRevision },
          );
          expect(updated.sessionRevision).toBe(session.sessionRevision + 1);
          expect(updated.selectedCandidateIds).toEqual([]);
        }
      } finally {
        await dialog.accept();
      }
      await upload;

      await expect(page.locator(".error-message")).toContainText(
        mode === "catalog-revision"
          ? "Workspace changed after restore inspection"
          : "Saved reviews changed after restore inspection",
      );
      const after = await snapshot(page);
      expect(await snapshot(other)).toEqual(after);
      if (mode === "catalog-revision") {
        expect(after.meta.revision).toBe(before.meta.revision + 1);
        expect(after.catalog.length).toBe(before.catalog.length + 1);
        expect(after.batches.length).toBe(before.batches.length + 1);
      } else {
        expect(after.meta).toEqual(before.meta);
        expect(after.catalog).toEqual(before.catalog);
        expect(after.batches).toEqual(before.batches);
        expect(after.previews).toEqual(before.previews);
        expect(after.receipts).toEqual(before.receipts);
        const afterSession = after.reviewSessions.find((item) => item.previewDigest === session.previewDigest);
        expect(afterSession?.sessionRevision).toBe(session.sessionRevision + 1);
        expect(afterSession?.selectedCandidateIds).toEqual([]);
      }
      const writes = evidence.observations
        .slice(observationStart)
        .filter(
          (event) =>
            event.type === "complete" &&
            event.mode === "readwrite" &&
            event.stores?.join(",") === "batches,catalog,meta,previews,receipts,reviewSessions",
        );
      expect(writes, "guarded restore must not complete an additional six-store write").toHaveLength(
        mode === "catalog-revision" ? 1 : 0,
      );
      await info.attach("restore-confirmation-race", {
        body: JSON.stringify({ mode, before, after, completedSixStoreWrites: writes.length }, null, 2),
        contentType: "application/json",
      });
      await other.close();
    },
  );
}
