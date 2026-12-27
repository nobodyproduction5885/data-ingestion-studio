import { apply, expect, openApp, pack, preview, prompt, reset, snapshot, test } from "./helpers";
import { rejectWithoutWrites, requestFor, storedRenderedReview, submit } from "./review-helpers";

test("schema failures at request, persisted preview and receipt boundaries preserve every store @edge", async ({
  page,
  evidence,
}, info) => {
  await openApp(page, evidence, info);
  await reset(page);
  await preview(page, pack([prompt("schema-boundary", "Schema boundary probe")]));
  const review = await storedRenderedReview(page);
  const request = requestFor(review);
  const observations = evidence.observations.length;
  await rejectWithoutWrites(page, { ...request, expectedWorkspaceRevision: -1 }, "schema_validation_failed");
  await rejectWithoutWrites(page, Object.assign({}, request, { unexpected: true }), "schema_validation_failed");
  expect(evidence.observations.slice(observations).some((event) => event.mode === "readwrite")).toBe(false);

  // Change only structured-clone results returned by IndexedDB, never persisted
  // data. Each read must validate structure before digest or replay processing.
  const corruptRead = async (store: "previews" | "receipts", mode: "readonly" | "readwrite") => {
    await page.evaluate(
      ({ store, mode }) => {
        const original = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function (...args: Parameters<typeof original>) {
          const result = original.apply(this, args);
          if (this.name === store && this.transaction.mode === mode) {
            IDBObjectStore.prototype.get = original;
            result.addEventListener(
              "success",
              () => {
                const value = result.result as Record<string, unknown> | undefined;
                if (!value) throw new Error("Expected stored schema boundary probe.");
                value.schemaVersion = "99.0";
              },
              { once: true },
            );
          }
          return result;
        };
      },
      { store, mode },
    );
  };
  for (const mode of ["readonly", "readwrite"] as const) {
    await corruptRead("previews", mode);
    await rejectWithoutWrites(page, request, "schema_validation_failed");
  }
  await apply(page);
  const applied = await snapshot(page);
  await corruptRead("receipts", "readonly");
  await rejectWithoutWrites(page, request, "schema_validation_failed");
  expect(await submit(page, request)).toMatchObject({ ok: true, result: { receipt: applied.receipts[0] } });
  expect(await snapshot(page)).toEqual(applied);
  await info.attach("schema-boundaries", {
    body: "Invalid request revision/unknown field, invalid preview schema version at both reads, and invalid receipt version all rejected without writes; ordinary apply and exact replay recovered.",
    contentType: "text/plain",
  });
});
