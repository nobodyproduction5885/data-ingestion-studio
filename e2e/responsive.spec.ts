import type { Locator, Page, TestInfo } from "@playwright/test";
import { test, expect, openApp, navigate, preview, apply, reset, pack, prompt, selectCandidate } from "./helpers";
import { renderedPreview } from "./review-helpers";

async function inspectLayout(page: Page, info: TestInfo, name: string) {
  for (const table of await page.locator(".candidate-table-wrap").all()) {
    const dimensions = await table.evaluate((element) => ({
      width: element.clientWidth,
      content: element.scrollWidth,
      overflow: getComputedStyle(element).overflowX,
    }));
    if (dimensions.content <= dimensions.width) continue;
    await info.attach(name + "-table-overflow", { body: JSON.stringify(dimensions), contentType: "application/json" });
    expect(["auto", "scroll"], name + " table must allow horizontal scrolling").toContain(dimensions.overflow);
    await table.scrollIntoViewIfNeeded();
    await table.hover();
    await page.mouse.wheel(dimensions.content, 0);
    await expect.poll(() => table.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    await expect(table.locator("th").last()).toBeInViewport();
    await page.screenshot({ path: info.outputPath(name + "-scrolled.png"), fullPage: false });
    await info.attach(name + "-scrolled", { path: info.outputPath(name + "-scrolled.png"), contentType: "image/png" });
    await page.mouse.wheel(-dimensions.content, 0);
    await expect.poll(() => table.evaluate((element) => element.scrollLeft)).toBe(0);
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    name + " horizontal overflow",
  ).toBe(true);
  await page.screenshot({ path: info.outputPath(name + ".png"), fullPage: true });
  await info.attach(name, { path: info.outputPath(name + ".png"), contentType: "image/png" });
}
async function reachable(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  await expect(control).toBeInViewport();
  await control.click({ trial: true });
}

test("principal workflow remains reachable with visible keyboard focus", async ({ page, evidence }, info) => {
  await openApp(page, evidence, info);
  expect(await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))).toEqual(info.project.use.viewport);
  await reset(page);
  await navigate(page, "Import workspace");
  await page.getByLabel("Target profile").selectOption("prompt-vault-prompt");
  for (const name of ["Copy generation brief", "Download generation brief"]) {
    await reachable(page.getByRole("button", { name, exact: true }));
  }
  await page
    .getByLabel("Candidate payload")
    .fill(JSON.stringify(pack([prompt("responsive", "Responsive reference workflow")])));
  const build = page.getByRole("button", { name: "Build preview", exact: true });
  const buildShadow = await build.evaluate((element) => getComputedStyle(element).boxShadow);
  await page.getByLabel("Candidate payload").focus();
  await page.keyboard.press("Tab");
  await expect(build).toBeFocused();
  expect(await build.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  await expect.poll(() => build.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe(buildShadow);
  await inspectLayout(page, info, "import-focus");
  const invalid = pack([prompt("invalid", "Readable validation finding")]);
  invalid.records[0].evidence = [{ provider: "Synthetic fixture", retrievedAt: "not-a-date" }];
  await page.getByLabel("Candidate payload").fill(JSON.stringify(invalid));
  await build.click();
  const schemaFinding = page.locator(".error-message");
  await expect(schemaFinding).toContainText("schema_format");
  await schemaFinding.scrollIntoViewIfNeeded();
  await expect(schemaFinding).toBeInViewport();
  expect(await schemaFinding.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await inspectLayout(page, info, "schema-validation");
  await preview(page, pack([prompt("invalid", "Readable validation finding", { namespace: "ambiguous::key" })]));
  const finding = page.locator(".issue-list");
  await finding.scrollIntoViewIfNeeded();
  await expect(finding).toBeInViewport();
  await expect(finding).toContainText("reserved");
  expect(await finding.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await inspectLayout(page, info, "validation");
  await preview(page, pack([prompt("responsive", "Responsive reference workflow")]));
  await reachable(page.getByRole("checkbox", { name: "Select Responsive reference workflow", exact: true }));
  await selectCandidate(page, "Responsive reference workflow", false);
  const currentDigest = (await renderedPreview(page)).digest;
  await expect(page.getByRole("button", { name: "Export reviewed handoff", exact: true })).toBeDisabled();
  await page.reload();
  await expect(page.locator(".local-state strong")).toHaveText("Local workspace");
  const saved = page.locator(".saved-review").filter({ hasText: currentDigest.slice(0, 12) });
  await reachable(saved.getByRole("button", { name: "Resume review", exact: true }));
  await saved.getByRole("button", { name: "Resume review", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Select Responsive reference workflow", exact: true }),
  ).not.toBeChecked();
  await selectCandidate(page, "Responsive reference workflow", true);
  for (const name of ["Export reviewed handoff", "Copy reviewed handoff"]) {
    const control = page.getByRole("button", { name, exact: true });
    await reachable(control);
    const bounds = await control.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.height, name + " stays compact when actions wrap").toBeLessThanOrEqual(60);
  }
  await reachable(saved.getByRole("button", { name: "Discard session", exact: true }));
  await reachable(page.getByRole("button", { name: "Apply to Studio catalog", exact: true }));
  await inspectLayout(page, info, "review");
  await apply(page);
  await navigate(page, "Catalog");
  await expect(page.locator(".catalog-table")).toContainText("Responsive reference workflow");
  await reachable(page.getByRole("button", { name: "Export view", exact: true }));
  await inspectLayout(page, info, "catalog");
  await navigate(page, "Batch history");
  await reachable(page.getByRole("button", { name: "Undo safely", exact: true }));
  await inspectLayout(page, info, "batch");
  await navigate(page, "Backup & settings");
  for (const name of ["Export workspace", "Restore backup", "Reset with demo data", "Reset to empty"]) {
    await reachable(page.getByRole("button", { name, exact: true }));
  }
  const empty = page.getByRole("button", { name: "Reset to empty", exact: true });
  const emptyShadow = await empty.evaluate((element) => getComputedStyle(element).boxShadow);
  await empty.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(empty).toBeFocused();
  expect(await empty.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  await expect.poll(() => empty.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe(emptyShadow);
  await inspectLayout(page, info, "settings-focus");
});
