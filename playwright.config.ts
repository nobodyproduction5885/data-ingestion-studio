import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const outputDir = process.env.INFUSION_BROWSER_OUTPUT_DIR ?? join(tmpdir(), "infusion-studio-browser-results");

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  outputDir,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["json", { outputFile: join(outputDir, "results.json") }]],
  use: {
    baseURL: "http://127.0.0.1:4177",
    browserName: "chromium",
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects: [
    { name: "chromium" },
    { name: "chromium-tablet", testMatch: "responsive.spec.ts", use: { viewport: { width: 1024, height: 768 } } },
    { name: "chromium-mobile", testMatch: "responsive.spec.ts", use: { viewport: { width: 390, height: 844 } } },
    { name: "edge", grep: /@edge/, use: { channel: "msedge" } },
  ],
  webServer: {
    command: "npm run build && node e2e/preview-server.mjs",
    url: "http://127.0.0.1:4177",
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
