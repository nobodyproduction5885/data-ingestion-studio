import type { Page } from "@playwright/test";
import type { ApplyByDigestRequest, PersistedPreviewSnapshot } from "../src/core/review-contract";
import type { PreviewResult } from "../src/core/types";
import { renderReviewSession } from "../src/core/review-session";
import { expect, snapshot } from "./helpers";

export const DRIVER = "/__test__/storage-driver.js";

export function requestFor(review: PersistedPreviewSnapshot): ApplyByDigestRequest {
  return {
    previewDigest: review.digest,
    expectedWorkspaceRevision: review.preview.workspaceRevision,
    selectedCandidateIds: review.preview.decisions.filter((item) => item.selected).map((item) => item.candidateId),
    resolutionIds: [],
  };
}

export async function submit(page: Page, request: ApplyByDigestRequest) {
  return page.evaluate(
    async ({ url, request }) => {
      const driver = (await import(url)) as typeof import("./storage-driver");
      try {
        return { ok: true as const, result: await driver.applyByDigest(request) };
      } catch (error) {
        return {
          ok: false as const,
          code: (error as { code?: string }).code,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
    { url: DRIVER, request },
  );
}

export async function rejectWithoutWrites(page: Page, request: ApplyByDigestRequest, code: string) {
  const before = await snapshot(page);
  expect(await submit(page, request)).toMatchObject({ ok: false, code });
  expect(await snapshot(page)).toEqual(before);
}

// Test-only inspection of the existing React fiber. No production hook, alternate
// apply handler, or IndexedDB write is added. The ordinary Apply button is clicked
// after tampering with the exact object held by the rendering/selection path.
export async function renderedPreview(page: Page, tamper?: "content" | "unknown"): Promise<PreviewResult> {
  return page.evaluate((tamper) => {
    type Fiber = {
      return?: Fiber;
      child?: Fiber;
      sibling?: Fiber;
      stateNode?: { current?: Fiber };
      memoizedProps?: { preview?: PreviewResult; onApply?: unknown };
    };
    const element = document.querySelector(".import-page");
    if (!element) throw new Error("Rendered import workspace not found.");
    const key = Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
    if (!key) throw new Error("React fiber not found on the rendered workspace.");
    let root = (element as unknown as Record<string, Fiber>)[key];
    while (root.return) root = root.return;
    // DOM fiber pointers may reference the alternate after a commit. Start from
    // the root's current tree so tampering always reaches the live apply closure.
    const pending = [root.stateNode?.current ?? root];
    let preview: PreviewResult | undefined;
    while (pending.length) {
      const fiber = pending.pop()!;
      if (fiber.memoizedProps?.preview && typeof fiber.memoizedProps.onApply === "function") {
        preview = fiber.memoizedProps.preview;
        break;
      }
      if (fiber.child) pending.push(fiber.child);
      if (fiber.sibling) pending.push(fiber.sibling);
    }
    if (!preview) throw new Error("Rendered preview object not found.");
    const before = structuredClone(preview);
    if (tamper === "content") {
      for (const decision of preview.decisions) {
        decision.normalizedData.title = "Injected title";
        decision.normalizedData.body = "Injected data";
        decision.evidence = [{ provider: "Injected evidence" }];
        decision.status = "conflict";
        decision.fingerprint = "0".repeat(64);
        decision.identityKey = "injected::identity";
        decision.existingRecordId = "injected-record";
        decision.existingFingerprint = "1".repeat(64);
        decision.operation = "alias";
      }
      preview.pack.source.sourceName = "Injected source";
    } else if (tamper === "unknown") {
      preview.decisions[0].candidateId = "candidate_missing";
    }
    return before;
  }, tamper);
}

export async function storedRenderedReview(page: Page) {
  const rendered = await renderedPreview(page);
  const state = await snapshot(page);
  const stored = state.previews.find((item) => item.digest === rendered.digest);
  expect(stored).toBeDefined();
  const session = state.reviewSessions.find((item) => item.previewDigest === rendered.digest);
  expect(session ? renderReviewSession(stored!, session) : stored!.preview).toEqual(rendered);
  return stored!;
}

// Corrupt only the structured-clone read result delivered to the application,
// never the database. This exercises both digest preflight and the in-transaction
// recheck while honoring the no-direct-database-write acceptance boundary.
export async function alterNextReviewRead(page: Page, mode: "readonly" | "readwrite", field: "content" | "state") {
  await page.evaluate(
    ({ mode, field }) => {
      const original = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (...args: Parameters<typeof original>) {
        const request = original.apply(this, args);
        if (this.name === "previews" && this.transaction.mode === mode) {
          IDBObjectStore.prototype.get = original;
          request.addEventListener(
            "success",
            () => {
              const value = request.result as PersistedPreviewSnapshot | undefined;
              if (!value) throw new Error("Expected persisted review for read fault.");
              if (field === "state") value.state = "invalidated";
              else value.preview.decisions[0].normalizedData.body = "Altered stored payload";
            },
            { once: true },
          );
        }
        return request;
      };
    },
    { mode, field },
  );
}

export async function failNextAdd(page: Page, store: "previews" | "receipts" | "reviewSessions") {
  await page.evaluate((store) => {
    const original = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args: Parameters<typeof original>) {
      if (this.name === store) {
        IDBObjectStore.prototype.add = original;
        throw new DOMException("Synthetic " + store + " storage failure", "QuotaExceededError");
      }
      return original.apply(this, args);
    };
  }, store);
}
