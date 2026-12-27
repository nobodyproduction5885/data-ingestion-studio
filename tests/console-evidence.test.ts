import { describe, expect, it } from "vitest";
import { isEdgeDownloadHubConsole } from "../e2e/console-evidence";

describe("browser console evidence provenance", () => {
  it("separately records only Edge's privileged downloads UI", () => {
    expect(isEdgeDownloadHubConsole("edge", "edge://downloads-hub/", "")).toBe(true);
    expect(isEdgeDownloadHubConsole("edge", "http://127.0.0.1:4177", "edge://downloads-hub/ui.js")).toBe(true);
    expect(isEdgeDownloadHubConsole("edge", "edge://downloads-hub", "")).toBe(true);
  });

  it("never exempts application-origin or unrelated browser diagnostics", () => {
    expect(isEdgeDownloadHubConsole("edge", "http://127.0.0.1:4177", "http://127.0.0.1:4177/app.js")).toBe(false);
    expect(isEdgeDownloadHubConsole("edge", "edge://settings/", "edge://settings/ui.js")).toBe(false);
    expect(isEdgeDownloadHubConsole("chromium", "edge://downloads-hub/", "edge://downloads-hub/ui.js")).toBe(false);
  });
});
