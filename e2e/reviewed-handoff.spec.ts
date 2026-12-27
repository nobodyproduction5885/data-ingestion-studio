import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Page, TestInfo } from "@playwright/test";
import { stableStringify } from "../src/core/canonical";
import type { GenerationBrief } from "../src/core/generation-brief";
import { createReviewSessionRecord } from "../src/core/review-session";
import type { ReviewedHandoff } from "../src/core/reviewed-handoff";
import type { PersistedPreviewSnapshot } from "../src/core/review-contract";
import { DRIVER, renderedPreview, failNextAdd } from "./review-helpers";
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
  sharedPage,
  ORIGIN,
  selectCandidate,
} from "./helpers";
import { historicalV2, inspectDatabase, seedHistoricalDatabase } from "./historical-fixtures";

async function downloadJson<T>(page: Page, info: TestInfo, button: string, label: string): Promise<T> {
  const event = page.waitForEvent("download");
  await page.getByRole("button", { name: button, exact: true }).click();
  const download = await event;
  expect(download.suggestedFilename()).toMatch(/^infusion-(generation|reviewed)-[a-z0-9-]+\.json$/);
  const path = info.outputPath(label + ".json");
  await download.saveAs(path);
  const bytes = await readFile(path);
  expect(bytes.length).toBeGreaterThan(0);
  const artifact = JSON.parse(bytes.toString("utf8")) as T;
  await info.attach(label, { path, contentType: "application/json" });
  await info.attach(label + "-download", {
    body: JSON.stringify({
      filename: download.suggestedFilename(),
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }),
    contentType: "application/json",
  });
  return artifact;
}

test("generation brief copy/download and persisted subset handoff are deterministic and read-only @edge", async ({
  page,
  context,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  await preview(page, pack([prompt("base", "Compiler packet checklist")]));
  await apply(page);
  await preview(
    page,
    pack([
      prompt("base", "Compiler packet checklist", { category: "Missing reviewed field" }),
      prompt("ocean", "Ocean atlas navigation"),
      prompt("recipe", "Seasonal recipe index"),
    ]),
  );
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
  const beforeBrief = await snapshot(page);
  await page.getByRole("button", { name: "Copy generation brief", exact: true }).click();
  await expect(page.locator(".notice-message")).toContainText("Copied generation brief");
  const copiedBrief = JSON.parse(await page.evaluate(() => navigator.clipboard.readText())) as GenerationBrief;
  const brief = await downloadJson<GenerationBrief>(page, info, "Download generation brief", "generation-brief");
  expect(brief).toEqual(copiedBrief);
  expect(brief.existingStudioIdentityKeys).toEqual([beforeBrief.catalog[0].identityKey]);
  await page.evaluate(
    async ({ url, brief }) => {
      const driver = (await import(url)) as typeof import("./storage-driver");
      await driver.assertGenerationBriefDigest(brief);
    },
    { url: DRIVER, brief },
  );
  expect(await snapshot(page)).toEqual(beforeBrief);
  await selectCandidate(page, "Seasonal recipe index", false);
  await expect(page.getByRole("button", { name: "Export reviewed handoff", exact: true })).toBeEnabled();
  const changed = await snapshot(page);
  const session = changed.reviewSessions.find((session) => session.state === "active")!;
  expect(session.sessionRevision).toBe(2);
  expect(session.selectedCandidateIds).toHaveLength(2);
  expect(changed.previews).toEqual(beforeBrief.previews);
  const beforeReload = await snapshot(page);
  await page.reload();
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
  await page.getByRole("button", { name: "Resume review", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Select Seasonal recipe index", exact: true })).not.toBeChecked();
  expect(await snapshot(page)).toEqual(beforeReload);
  // Caller-owned render data has no authority over persisted export material.
  await renderedPreview(page, "content");
  const observations = evidence.observations.length;
  const handoff = await downloadJson<ReviewedHandoff>(page, info, "Export reviewed handoff", "reviewed-handoff");
  const repeated = await downloadJson<ReviewedHandoff>(
    page,
    info,
    "Export reviewed handoff",
    "reviewed-handoff-repeat",
  );
  expect(repeated).toEqual(handoff);
  const { handoffDigest, ...material } = handoff;
  expect(handoffDigest).toBe(createHash("sha256").update(stableStringify(material)).digest("hex"));
  await page.evaluate(
    async ({ url, handoff }) => {
      const driver = (await import(url)) as typeof import("./storage-driver");
      await driver.assertReviewedHandoffDigest(handoff);
    },
    { url: DRIVER, handoff },
  );
  const saved = beforeReload.previews.find((item) => item.digest === session.previewDigest)!;
  const selected = saved.preview.decisions.filter((item) => session.selectedCandidateIds.includes(item.candidateId));
  expect(handoff.selectedCandidateIds).toEqual(session.selectedCandidateIds);
  expect(handoff.selectedStudioIdentityKeys).toEqual(selected.map((item) => item.identityKey));
  expect(handoff.selectedFingerprints).toEqual(selected.map((item) => item.fingerprint));
  expect(handoff.selectedPack.records.map((item) => item.operation)).toEqual(["enrich_missing_fields", "add"]);
  expect(handoff.selectedPack.records.map((item) => item.data)).toEqual(selected.map((item) => item.normalizedData));
  expect(handoff.selectedPack.records.map((item) => item.evidence)).toEqual(selected.map((item) => item.evidence));
  expect(handoff.studioWorkspaceRevision).toBe(saved.preview.workspaceRevision);
  expect(handoff.selectedPack.source.verification).toBe("official");
  const forbidden = new Set([
    "targetRevision",
    "targetRecordId",
    "targetVersionToken",
    "targetAuthorization",
    "targetConfirmation",
    "targetReceipt",
    "targetVerificationApproval",
  ]);
  const inspect = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      expect(forbidden.has(key), key).toBe(false);
      inspect(child);
    }
  };
  inspect(handoff);
  await page.getByRole("button", { name: "Copy reviewed handoff", exact: true }).click();
  await expect(page.locator(".notice-message")).toContainText("Copied reviewed handoff");
  expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual(handoff);
  expect(await snapshot(page)).toEqual(beforeReload);
  expect(evidence.observations.slice(observations).filter((event) => event.mode === "readwrite")).toEqual([]);
  await page.screenshot({ path: info.outputPath("reviewed-workspace.png"), fullPage: true });
  await info.attach("reviewed-workspace", {
    path: info.outputPath("reviewed-workspace.png"),
    contentType: "image/png",
  });
  await apply(page);
  const applied = await snapshot(page);
  const appliedSession = applied.reviewSessions.find((item) => item.previewDigest === session.previewDigest)!;
  const receipt = applied.receipts.find((item) => item.previewDigest === session.previewDigest)!;
  expect(appliedSession).toMatchObject({
    state: "applied",
    sessionRevision: 3,
    selectedCandidateIds: session.selectedCandidateIds,
    appliedReceiptId: receipt.id,
  });
  expect(applied.catalog).toHaveLength(2);
  expect(applied.catalog.every((item) => item.verification === "unverified")).toBe(true);
  expect(applied.previews.find((item) => item.digest === session.previewDigest)!.preview).toEqual(saved.preview);
  await page.getByText("Applied locally · saved sessions", { exact: true }).click();
  const appliedRow = page.locator(".saved-review").filter({ hasText: session.previewDigest.slice(0, 12) });
  await appliedRow.getByRole("button", { name: "Discard applied session", exact: true }).click();
  await expect(page.locator(".notice-message")).toContainText("Discarded");
  const discarded = await snapshot(page);
  expect(discarded.reviewSessions).toEqual(
    applied.reviewSessions.filter((item) => item.previewDigest !== session.previewDigest),
  );
  expect({ ...discarded, reviewSessions: applied.reviewSessions }).toEqual(applied);
});

test("session creation fails before rendered review and applied-session failure rolls back all six stores @edge", async ({
  page,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  const input = pack([prompt("atomic", "Compiler procedure checklist")]);
  await navigate(page, "Import workspace");
  await page.getByLabel("Target profile").selectOption(input.target.profile);
  await page.getByLabel("Candidate payload").fill(JSON.stringify(input));
  const beforeCreate = await snapshot(page);
  await failNextAdd(page, "reviewSessions");
  await page.getByRole("button", { name: "Build preview", exact: true }).click();
  await expect(page.locator(".error-message")).toContainText("Synthetic reviewSessions storage failure");
  await expect(page.locator(".preview-workspace")).toHaveCount(0);
  const failedCreate = await snapshot(page);
  expect(failedCreate.reviewSessions).toEqual([]);
  expect(failedCreate.previews).toHaveLength(1);
  expect({ ...failedCreate, previews: beforeCreate.previews }).toEqual(beforeCreate);
  await preview(page, input);
  const beforeApply = await snapshot(page);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof original>) {
      if (this.name === "reviewSessions") {
        IDBObjectStore.prototype.put = original;
        throw new DOMException("Synthetic applied session failure", "QuotaExceededError");
      }
      return original.apply(this, args);
    };
  });
  const observationStart = evidence.observations.length;
  await page.getByRole("button", { name: "Apply to Studio catalog", exact: true }).click();
  await expect(page.locator(".error-message")).toContainText("Synthetic applied session failure");
  expect(await snapshot(page)).toEqual(beforeApply);
  expect(
    evidence.observations
      .slice(observationStart)
      .filter(
        (event) =>
          event.type === "abort" && event.stores?.join(",") === "batches,catalog,meta,previews,receipts,reviewSessions",
      ),
  ).toHaveLength(1);
  await apply(page);
  expect((await snapshot(page)).reviewSessions[0]).toMatchObject({ state: "applied", sessionRevision: 2 });
});

test("two rendered pages reject lost selection updates and resume newest state @edge", async ({
  page,
  context,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  await preview(
    page,
    pack([prompt("first", "Compiler outline checklist"), prompt("second", "Ocean atlas navigation")]),
  );
  const other = await sharedPage(context, evidence, info);
  await other.getByRole("button", { name: "Resume review", exact: true }).click();
  const before = await snapshot(page);
  const session = before.reviewSessions[0];
  await selectCandidate(page, "Ocean atlas navigation", false);
  await expect(page.getByRole("button", { name: "Export reviewed handoff", exact: true })).toBeEnabled();
  const accepted = await snapshot(page);
  expect(accepted.reviewSessions[0].sessionRevision).toBe(session.sessionRevision + 1);
  await other.getByRole("checkbox", { name: "Select Compiler outline checklist", exact: true }).click();
  await expect(other.locator(".error-message")).toContainText("changed in another page");
  expect(await snapshot(other)).toEqual(accepted);
  await other.getByRole("button", { name: "Resume review", exact: true }).click();
  await expect(other.getByRole("checkbox", { name: "Select Compiler outline checklist", exact: true })).toBeChecked();
  await expect(other.getByRole("checkbox", { name: "Select Ocean atlas navigation", exact: true })).not.toBeChecked();
  expect(accepted.previews).toEqual(before.previews);
  await info.attach("lost-update-rejection", {
    body: JSON.stringify(
      {
        before: session,
        accepted: accepted.reviewSessions[0],
        lostUpdate: "rejected without writes; second page resumed accepted state",
      },
      null,
      2,
    ),
    contentType: "application/json",
  });
});

test("storage API rejects revision/selection errors, empty export, races and stale local apply while intact historical export succeeds @edge", async ({
  page,
  context,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  await preview(
    page,
    pack([prompt("historic", "Historical compiler recipe"), prompt("other", "Lunar schedule outline")]),
  );
  const before = await snapshot(page);
  const session = before.reviewSessions[0];
  const result = await page.evaluate(
    async ({ url, session }) => {
      const driver = (await import(url)) as typeof import("./storage-driver");
      const errors: Array<string | undefined> = [];
      for (const [ids, expected] of [
        [[], 0],
        [["missing"], 1],
        [[session.selectedCandidateIds[0], session.selectedCandidateIds[0]], 1],
      ] as Array<[string[], number]>) {
        try {
          await driver.updateReviewSelection(session.previewDigest, ids, expected);
        } catch (error) {
          errors.push((error as { code: string }).code);
        }
      }
      const accepted = await driver.updateReviewSelection(session.previewDigest, [], 1);
      let empty;
      try {
        await driver.exportReviewedHandoff(session.previewDigest, accepted.sessionRevision);
      } catch (error) {
        empty = (error as { code: string }).code;
      }
      const restored = await driver.updateReviewSelection(
        session.previewDigest,
        session.selectedCandidateIds,
        accepted.sessionRevision,
      );
      const races = await Promise.allSettled([
        driver.updateReviewSelection(
          session.previewDigest,
          session.selectedCandidateIds.slice(0, 1),
          restored.sessionRevision,
        ),
        driver.updateReviewSelection(
          session.previewDigest,
          session.selectedCandidateIds.slice(1),
          restored.sessionRevision,
        ),
      ]);
      return {
        errors,
        empty,
        race: races.map((item) => (item.status === "fulfilled" ? "accepted" : item.reason.code)),
        newest: await driver.getReviewSession(session.previewDigest),
      };
    },
    { url: DRIVER, session },
  );
  expect(result.errors).toEqual([
    "review_session_revision_mismatch",
    "candidate_selection_unknown",
    "candidate_selection_duplicate",
  ]);
  expect(result.empty).toBe("candidate_selection_empty");
  expect(result.race.sort()).toEqual(["accepted", "review_session_revision_mismatch"]);
  const newest = result.newest!;
  const other = await sharedPage(context, evidence, info);
  await preview(other, pack([prompt("advance", "Ocean atlas navigation")]));
  await apply(other);
  const advanced = await snapshot(page);
  const historic = await page.evaluate(
    async ({ url, digest, revision }) => {
      const driver = (await import(url)) as typeof import("./storage-driver");
      const handoff = await driver.exportReviewedHandoff(digest, revision);
      let local;
      try {
        await driver.applyReviewSession(digest, revision);
      } catch (error) {
        local = (error as Error).message;
      }
      return { handoff, local };
    },
    { url: DRIVER, digest: session.previewDigest, revision: newest.sessionRevision },
  );
  expect(historic.handoff.studioWorkspaceRevision).toBe(before.meta.revision);
  expect(historic.local).toContain("Preview is stale");
  expect(await snapshot(page)).toEqual(advanced);
  await info.attach("session-api-race-and-historical-export", {
    body: JSON.stringify({ result, historic }, null, 2),
    contentType: "application/json",
  });
});

test("actual serialized v2 fixture upgrades additively with exact old keys/data/index definitions and idempotent reopen @edge", async ({
  page,
  evidence,
}, info) => {
  await seedHistoricalDatabase(page);
  expect(await inspectDatabase(page)).toEqual(historicalV2);
  await openApp(page, evidence, info);
  const after = await inspectDatabase(page);
  expect(after.version).toBe(3);
  expect(after.stores.filter((store) => store.name !== "reviewSessions")).toEqual(historicalV2.stores);
  expect(after.stores.find((store) => store.name === "reviewSessions")).toEqual({
    name: "reviewSessions",
    keyPath: "previewDigest",
    autoIncrement: false,
    indexes: [
      { name: "by-profile", keyPath: "profileId", unique: false, multiEntry: false },
      { name: "by-state", keyPath: "state", unique: false, multiEntry: false },
      { name: "by-updated-at", keyPath: "updatedAt", unique: false, multiEntry: false },
    ],
    keys: [],
    values: [],
  });
  await page.reload();
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
  expect(await inspectDatabase(page)).toEqual(after);
  await info.attach("v2-to-v3-exact-preservation", {
    body: JSON.stringify({ before: historicalV2, after }, null, 2),
    contentType: "application/json",
  });
});

test("stored corrupt session fails closed, remains visible until explicit discard, then normal review recovers @edge", async ({
  page,
  evidence,
}, info) => {
  const active = historicalV2.stores
    .find((store) => store.name === "previews")!
    .values.find((value) => (value as PersistedPreviewSnapshot).state === "active") as PersistedPreviewSnapshot;
  const corrupt = { ...createReviewSessionRecord(active), selectedCandidateIds: ["unknown-candidate"] };
  await seedHistoricalDatabase(page, corrupt);
  await openApp(page, evidence, info);
  const before = await snapshot(page);
  await expect(page.getByRole("alert")).toContainText("corrupt");
  await expect(page.getByRole("button", { name: "Resume review", exact: true })).toBeDisabled();
  const errors = await page.evaluate(
    async ({ url, digest }) => {
      const driver = (await import(url)) as typeof import("./storage-driver");
      const errors: string[] = [];
      for (const action of [
        () => driver.resumeReviewSession(digest),
        () => driver.exportReviewedHandoff(digest, 1),
        () => driver.applyReviewSession(digest, 1),
      ]) {
        try {
          await action();
        } catch (error) {
          errors.push((error as { code: string }).code);
        }
      }
      return errors;
    },
    { url: DRIVER, digest: active.digest },
  );
  expect(errors).toEqual(Array(3).fill("candidate_selection_unknown"));
  expect(await snapshot(page)).toEqual(before);
  await page.getByRole("button", { name: "Discard session", exact: true }).click();
  await expect(page.locator(".notice-message")).toContainText("Discarded");
  const after = await snapshot(page);
  expect(after.reviewSessions).toEqual([]);
  expect({ ...after, reviewSessions: before.reviewSessions }).toEqual(before);
  await preview(page, pack([prompt("recovery", "Seasonal recipe checklist")]));
  await downloadJson(page, info, "Export reviewed handoff", "corrupt-session-recovered-handoff");
  await apply(page);
});
