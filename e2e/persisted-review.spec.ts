import { readFile } from "node:fs/promises";
import type { WorkspaceBackupV2 } from "../src/core/backup-v2";
import type { WorkspaceExport } from "../src/core/types";
import {
  test,
  expect,
  openApp,
  navigate,
  preview,
  apply,
  reset,
  pack,
  prompt,
  snapshot,
  recordState,
  sharedPage,
  selectCandidate,
  undoAt,
} from "./helpers";
import {
  DRIVER,
  requestFor,
  submit,
  rejectWithoutWrites,
  renderedPreview,
  storedRenderedReview,
  alterNextReviewRead,
  failNextAdd,
} from "./review-helpers";

test("persisted review survives reload and rendered tampering cannot change add or enrichment @edge", async ({
  page,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  const original = prompt("review-base", "Compiler packet checklist");
  await preview(page, pack([original]));
  await apply(page);
  const input = pack([
    { ...original, category: "Missing field from stored review" },
    prompt("island", "Ocean atlas navigation"),
  ]);
  await preview(page, input);
  const saved = await storedRenderedReview(page);
  expect(saved.state).toBe("active");
  expect(saved.expiresAt).toBeUndefined();
  expect(saved.preview.decisions.map((item) => item.status)).toEqual(["enrich_existing", "new"]);
  const beforeReload = await snapshot(page);
  await page.reload();
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
  await expect(page.locator(".preview-workspace")).toHaveCount(0);
  expect(await snapshot(page)).toEqual(beforeReload);
  await preview(page, input);
  const review = await storedRenderedReview(page);
  expect(review.digest).not.toBe(saved.digest);
  expect((await snapshot(page)).previews).toContainEqual(saved);
  const before = await snapshot(page);
  expect(await renderedPreview(page, "content")).toEqual(review.preview);
  expect(await snapshot(page)).toEqual(before);
  const observations = evidence.observations.length;
  await apply(page);
  const after = await recordState(page, info, "stored-content-applied-after-rendered-tampering", [4, 2, 2]);
  const updated = after.catalog.find((item) => item.data.slug === "review-base")!;
  const added = after.catalog.find((item) => item.data.slug === "island")!;
  expect(updated.data.category).toBe("Missing field from stored review");
  expect(updated.data.title).toBe(original.title);
  expect(added.data).toEqual(review.preview.decisions[1].normalizedData);
  expect(added.evidence).toEqual(review.preview.decisions[1].evidence);
  expect(updated.evidence).toEqual(review.preview.decisions[0].evidence);
  expect(after.catalog.every((item) => item.verification === "unverified")).toBe(true);
  const receipt = after.receipts.find((item) => item.previewDigest === review.digest)!;
  const batch = after.batches.find((item) => item.id === receipt.batchId)!;
  expect(receipt).toMatchObject({
    previewDigest: review.digest,
    previewId: review.preview.id,
    profileId: review.preview.profileId,
    profileVersion: review.preview.profileVersion,
    workspaceRevisionBefore: 3,
    workspaceRevisionAfter: 4,
    selectedCandidateIds: requestFor(review).selectedCandidateIds.sort(),
    selectedIdentityKeys: review.preview.decisions.map((item) => item.identityKey).sort(),
    appliedAt: batch.appliedAt,
  });
  expect(batch.addedCount).toBe(1);
  expect(batch.enrichedCount).toBe(1);
  expect(batch.source).toEqual(review.preview.pack.source);
  expect(after.previews.find((item) => item.digest === review.digest)).toEqual({
    ...review,
    state: "applied",
    appliedReceiptId: receipt.id,
  });
  expect(
    evidence.observations
      .slice(observations)
      .filter(
        (item) =>
          item.type === "complete" &&
          item.mode === "readwrite" &&
          item.stores?.join(",") === "batches,catalog,meta,previews,receipts,reviewSessions",
      ),
  ).toHaveLength(1);
  await info.attach("reload-and-tampering", {
    body: JSON.stringify({ saved, review, receipt, batch }, null, 2),
    contentType: "application/json",
  });
});

test("rendered selection cannot replace saved selection and all invalid storage selections make zero writes @edge", async ({
  page,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  await preview(page, pack([prompt("unknown", "Unknown selection probe")]));
  const beforeUnknown = await snapshot(page);
  await renderedPreview(page, "unknown");
  await apply(page);
  const appliedUnknown = await snapshot(page);
  expect(appliedUnknown.receipts[0].selectedCandidateIds).toEqual(beforeUnknown.reviewSessions[0].selectedCandidateIds);
  expect(appliedUnknown.catalog[0].data).toEqual(beforeUnknown.previews[0].preview.decisions[0].normalizedData);
  const input = pack([
    prompt("fresh", "Lunar schedule compilation"),
    prompt("unknown", "Unknown selection probe"),
    prompt("similar", "Unknown selection probe"),
    prompt("unknown", "Changed protected content"),
    prompt("invalid", "Missing required body", { body: "" }),
    prompt("adapter", "Adapter operation probe"),
  ]);
  input.records[5].operation = "alias";
  await preview(page, input);
  const review = await storedRenderedReview(page);
  const request = requestFor(review);
  expect(review.preview.decisions.map((item) => item.status)).toEqual([
    "new",
    "exact_duplicate",
    "probable_duplicate",
    "conflict",
    "invalid",
    "unsupported",
  ]);
  for (const [selectedCandidateIds, code] of [
    [[], "candidate_selection_empty"],
    [["candidate_missing"], "candidate_selection_unknown"],
    [[request.selectedCandidateIds[0], request.selectedCandidateIds[0]], "candidate_selection_duplicate"],
  ] as Array<[string[], string]>) {
    await rejectWithoutWrites(page, { ...request, selectedCandidateIds }, code);
  }
  await rejectWithoutWrites(page, { ...request, resolutionIds: ["reserved-resolution"] }, "resolution_not_supported");
  for (const decision of review.preview.decisions.slice(1)) {
    await rejectWithoutWrites(
      page,
      { ...request, selectedCandidateIds: [decision.candidateId] },
      "candidate_selection_not_applicable",
    );
  }
  // A real built-in profile generates a low-value missing-field enrichment.
  await reset(page, true);
  await preview(page, {
    kind: "nw.infusion-pack",
    schemaVersion: "1.0",
    target: {
      app: "app-identification-fish / future animal catalog",
      profile: "texas-species-reference",
      profileVersion: "1.0",
    },
    source: { kind: "manual" },
    records: [
      { data: { scientificName: "Lynx rufus", commonName: "Bobcat", taxonomicKingdom: "Animalia" }, evidence: [] },
    ],
  });
  const low = await storedRenderedReview(page);
  expect(low.preview.decisions[0].status).toBe("low_value");
  await rejectWithoutWrites(
    page,
    { ...requestFor(low), selectedCandidateIds: [low.preview.decisions[0].candidateId] },
    "candidate_selection_not_applicable",
  );
  await info.attach("selection-rejections", {
    body: "Unknown rendered ID; empty, duplicate, unknown, exact/probable duplicate, conflict, invalid, unsupported, low-value and reserved-resolution requests all preserved all five stores.",
    contentType: "text/plain",
  });
});

test("two pages concurrently submit one digest and exact replay preserves one immutable receipt @edge", async ({
  page,
  context,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  await preview(
    page,
    pack([
      prompt("compiler", "Compiler mapping outline"),
      prompt("ocean", "Ocean atlas navigation"),
      prompt("recipe", "Seasonal recipe index"),
    ]),
  );
  await selectCandidate(page, "Seasonal recipe index", false);
  await expect(page.getByRole("button", { name: "Apply to Studio catalog", exact: true })).toBeEnabled();
  const review = await storedRenderedReview(page);
  const savedSession = (await snapshot(page)).reviewSessions.find((item) => item.previewDigest === review.digest)!;
  const request = { ...requestFor(review), selectedCandidateIds: savedSession.selectedCandidateIds };
  const other = await sharedPage(context, evidence, info);
  expect(other.context()).toBe(page.context());
  // Hold each first hash after its coherent database read, so both submissions
  // definitely prepare against the same active snapshot before either commits.
  for (const target of [page, other]) {
    await target.evaluate(async (url) => {
      await import(url);
      const scope = window as unknown as { releaseReviewHash?: () => void; reviewHashWaiting?: boolean };
      const original = crypto.subtle.digest.bind(crypto.subtle);
      crypto.subtle.digest = async (...args) => {
        crypto.subtle.digest = original;
        scope.reviewHashWaiting = true;
        await new Promise<void>((resolve) => {
          scope.releaseReviewHash = resolve;
        });
        return original(...args);
      };
    }, DRIVER);
  }
  const first = submit(page, request);
  const second = submit(other, { ...request, selectedCandidateIds: [...request.selectedCandidateIds].reverse() });
  for (const target of [page, other]) {
    await expect
      .poll(() => target.evaluate(() => (window as unknown as { reviewHashWaiting: boolean }).reviewHashWaiting))
      .toBe(true);
  }
  await Promise.all(
    [page, other].map((target) =>
      target.evaluate(() => (window as unknown as { releaseReviewHash: () => void }).releaseReviewHash()),
    ),
  );
  const results = await Promise.all([first, second]);
  expect(results[0]).toMatchObject({ ok: true });
  expect(results[1]).toEqual(results[0]);
  const after = await recordState(page, info, "concurrent-exact-submit", [3, 2, 1]);
  expect(after.receipts).toHaveLength(1);
  expect(after.previews).toHaveLength(1);
  expect(after.previews[0].state).toBe("applied");
  expect(await submit(other, request)).toEqual(results[0]);
  expect(await snapshot(page)).toEqual(after);
  await rejectWithoutWrites(
    page,
    { ...request, selectedCandidateIds: [request.selectedCandidateIds[0]] },
    "applied_preview_selection_mismatch",
  );
  await rejectWithoutWrites(page, { ...request, expectedWorkspaceRevision: 3 }, "applied_preview_selection_mismatch");
  await rejectWithoutWrites(page, { ...request, previewDigest: "f".repeat(64) }, "persisted_preview_not_active");
  await rejectWithoutWrites(
    page,
    { ...request, selectedCandidateIds: [...request.selectedCandidateIds, request.selectedCandidateIds[0]] },
    "candidate_selection_duplicate",
  );
  await rejectWithoutWrites(page, { ...request, resolutionIds: ["reserved-resolution"] }, "resolution_not_supported");
  // The rendered original page's Apply closure is an exact replay too when the
  // locally selected subset matches; no reload or extra mutation is required.
  await apply(page);
  expect(await snapshot(page)).toEqual(after);
  await rejectWithoutWrites(page, { ...request, selectedCandidateIds: [] }, "candidate_selection_empty");
  await undoAt(page, 0);
  await expect(page.locator(".notice-message")).toContainText("safely undone");
  const undone = await recordState(page, info, "exact-replay-after-undo", [4, 0, 1]);
  const historical = await submit(other, request);
  expect(historical).toMatchObject({
    ok: true,
    result: { receipt: after.receipts[0], batch: { id: after.batches[0].id, undoneAt: undone.batches[0].undoneAt } },
  });
  expect(await snapshot(page)).toEqual(undone);
  await info.attach("concurrent-results-and-replays", {
    body: JSON.stringify(results, null, 2),
    contentType: "application/json",
  });
});

test("preview snapshots clone before awaiting and digest reuse cannot replace stored content", async ({
  page,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  const input = pack([prompt("clone", "Immutable clone probe")]);
  const outcome = await page.evaluate(
    async ({ url, input }) => {
      const driver = (await import(url)) as typeof import("./storage-driver");
      const meta = await driver.getWorkspaceMeta();
      const built = await driver.buildPreview(
        input,
        driver.getProfile(input.target.profile),
        await driver.listCatalog(),
        meta.revision,
      );
      const original = structuredClone(built);
      const pending = driver.persistPreview(built);
      built.decisions[0].normalizedData.title = "Mutation during persistence";
      const saved = await pending;
      const identical = await driver.persistPreview(original);
      const changed = structuredClone(original);
      changed.summary.total += 1; // Same digest; a different complete stored snapshot.
      let collision;
      try {
        await driver.persistPreview(changed);
      } catch (error) {
        collision = (error as { code: string }).code;
      }
      const altered = structuredClone(original);
      altered.decisions[0].evidence.push({ provider: "Changed after digest" });
      let mismatch;
      try {
        await driver.persistPreview(altered);
      } catch (error) {
        mismatch = (error as { code: string }).code;
      }
      return { saved, identical, original, collision, mismatch };
    },
    { url: DRIVER, input },
  );
  expect(outcome.saved.preview).toEqual(outcome.original);
  expect(outcome.identical).toEqual(outcome.saved);
  expect(outcome.collision).toBe("persisted_preview_digest_mismatch");
  expect(outcome.mismatch).toBe("persisted_preview_digest_mismatch");
  const state = await snapshot(page);
  expect(state.previews).toEqual([outcome.saved]);
  expect([state.meta.revision, state.catalog.length, state.batches.length, state.receipts.length]).toEqual([
    2, 0, 0, 0,
  ]);
  await info.attach("clone-and-digest-collision", {
    body: JSON.stringify(outcome, null, 2),
    contentType: "application/json",
  });
});

test("expiry and altered or inactive persisted reads reject without writes and recover without reload @edge", async ({
  page,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  const input = pack([prompt("expiry", "Expiry contract probe")]);
  const expired = await page.evaluate(
    async ({ url, input }) => {
      const driver = (await import(url)) as typeof import("./storage-driver");
      const meta = await driver.getWorkspaceMeta();
      const built = await driver.buildPreview(
        input,
        driver.getProfile(input.target.profile),
        await driver.listCatalog(),
        meta.revision,
      );
      return driver.persistPreview(built, { expiresAt: "2000-01-01T00:00:00.000Z" });
    },
    { url: DRIVER, input },
  );
  await rejectWithoutWrites(page, requestFor(expired), "persisted_preview_expired");
  let navigations = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations += 1;
  });
  for (const [mode, field, message] of [
    ["readonly", "content", "integrity verification failed"],
    ["readwrite", "content", "changed after preflight"],
    ["readwrite", "state", "only active previews may be applied"],
  ] as const) {
    await preview(page, input);
    const before = await snapshot(page);
    await alterNextReviewRead(page, mode, field);
    await page.getByRole("button", { name: "Apply to Studio catalog" }).click();
    await expect(page.locator(".error-message")).toContainText(message);
    await expect(page.locator(".preview-workspace")).toHaveCount(0);
    expect(await snapshot(page)).toEqual(before);
    await expect(page.locator(".workspace-facts")).toHaveText("0records0batchesr2revision");
  }
  await preview(page, input);
  await apply(page);
  await recordState(page, info, "invalid-persisted-review-recovery", [3, 1, 1]);
  expect(navigations).toBe(0);
});

test("persistence failure exposes no applyable preview and receipt failure rolls back every store @edge", async ({
  page,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  const input = pack([prompt("atomic", "Atomic receipt probe")]);
  await preview(page, input);
  const before = await snapshot(page);
  await failNextAdd(page, "previews");
  await page.getByRole("button", { name: "Build preview", exact: true }).click();
  await expect(page.locator(".error-message")).toContainText("Synthetic previews storage failure");
  await expect(page.locator(".preview-workspace")).toHaveCount(0);
  expect(await snapshot(page)).toEqual(before);
  await preview(page, input);
  const ready = await snapshot(page);
  const observations = evidence.observations.length;
  await failNextAdd(page, "receipts");
  await page.getByRole("button", { name: "Apply to Studio catalog" }).click();
  await expect(page.locator(".error-message")).toContainText("Synthetic receipts storage failure");
  expect(await snapshot(page)).toEqual(ready);
  expect(
    evidence.observations
      .slice(observations)
      .filter(
        (item) =>
          item.type === "abort" &&
          item.mode === "readwrite" &&
          item.stores?.join(",") === "batches,catalog,meta,previews,receipts,reviewSessions",
      ),
  ).toHaveLength(1);
  await apply(page);
  const after = await recordState(page, info, "receipt-failure-retry", [3, 1, 1]);
  expect(after.receipts).toHaveLength(1);
  expect(after.previews.filter((item) => item.state === "applied")).toHaveLength(1);
});

// Keep each destructive replacement in its own browser context/test budget.
// Assert all original six-store, stale-preview and cross-tab invariants.
for (const operation of ["demo", "empty", "restore"] as const) {
  test(`${operation} replacement clears review stores atomically @edge`, async ({ page, context, evidence }, info) => {
    await openApp(page, evidence, info);
    await reset(page);
    await preview(page, pack([prompt("applied-" + operation, "Compiler archive " + operation)]));
    await apply(page);
    const other = await sharedPage(context, evidence, info);
    await preview(other, pack([prompt("pending-" + operation, "Ocean navigation " + operation)]));
    const active = await storedRenderedReview(other);
    const before = await snapshot(page);
    expect(before.receipts.length).toBeGreaterThan(0);
    expect(before.previews.some((item) => item.state === "active")).toBe(true);
    const oldRequests = before.previews.map(requestFor);
    const replacementObservation = evidence.observations.length;
    let expectedCatalog: number;
    let expectedBatches = 0;
    let backup: WorkspaceExport | undefined;
    if (operation === "restore") {
      await navigate(page, "Backup & settings");
      const event = page.waitForEvent("download");
      await page.getByRole("button", { name: "Export workspace", exact: true }).click();
      const download = await event;
      const path = await download.path();
      expect(path).not.toBeNull();
      const exported = JSON.parse(await readFile(path!, "utf8")) as WorkspaceBackupV2;
      expect(exported.schemaVersion).toBe("2.0");
      expect(exported.manifest.application).toBe("data-ingestion-studio");
      expect(exported.manifest.members.previews.count).toBe(before.previews.length);
      expect(exported.manifest.members.receipts.count).toBe(before.receipts.length);
      expect(exported.manifest.members.reviewSessions.count).toBe(before.reviewSessions.length);
      // v2 preserves review state. Construct a genuine v1 fixture to prove legacy
      // restore explicitly invalidates those review stores, without reverting export to v1.
      backup = {
        kind: exported.kind,
        schemaVersion: "1.0",
        exportedAt: exported.exportedAt,
        meta: exported.meta,
        catalog: exported.catalog,
        batches: exported.batches,
      };
      expect(Object.keys(backup).sort()).toEqual(["batches", "catalog", "exportedAt", "kind", "meta", "schemaVersion"]);
      await download.delete();
      expectedCatalog = backup.catalog.length;
      expectedBatches = backup.batches.length;
      for (const accept of [false, true]) {
        const event = page.waitForEvent("dialog");
        const upload = page.locator('.settings-actions input[type="file"]').setInputFiles({
          name: "v1-review-invalidation.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(backup)),
        });
        const dialog = await event;
        expect(dialog.type()).toBe("confirm");
        await (accept ? dialog.accept() : dialog.dismiss());
        await upload;
        await expect(page.locator(".notice-message")).toContainText(accept ? "Restored" : "restore cancelled");
        if (!accept) expect(await snapshot(page)).toEqual(before);
      }
    } else {
      await reset(page, operation === "demo", false);
      await reset(page, operation === "demo", true);
      expectedCatalog = operation === "demo" ? 5 : 0;
    }
    const after = await recordState(page, info, operation + "-cleared-review-stores", [
      before.meta.revision + 1,
      expectedCatalog,
      expectedBatches,
    ]);
    expect(
      evidence.observations
        .slice(replacementObservation)
        .filter(
          (item) =>
            item.type === "complete" &&
            item.mode === "readwrite" &&
            item.stores?.join(",") === "batches,catalog,meta,previews,receipts,reviewSessions",
        ),
    ).toHaveLength(1);
    expect(after.previews).toEqual([]);
    expect(after.receipts).toEqual([]);
    expect(after.reviewSessions).toEqual([]);
    if (backup) {
      const byId = <T extends { id: string }>(items: T[]) => [...items].sort((a, b) => a.id.localeCompare(b.id));
      expect(byId(after.catalog)).toEqual(byId(backup.catalog));
      expect(byId(after.batches)).toEqual(byId(backup.batches));
    }
    for (const request of oldRequests) await rejectWithoutWrites(page, request, "persisted_preview_not_active");
    await other.getByRole("button", { name: "Apply to Studio catalog" }).click();
    await expect(other.locator(".error-message")).toContainText("Persisted preview was not found");
    await expect(other.locator(".preview-workspace")).toHaveCount(0);
    expect(await snapshot(other)).toEqual(after);
    await rejectWithoutWrites(other, requestFor(active), "persisted_preview_not_active");
    await page.reload();
    await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
    expect(await snapshot(page)).toEqual(after);
    await other.close();
  });
}
