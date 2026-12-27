import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";

const host = "127.0.0.1";
const port = 4177;
// Probe even non-HTTP listeners. Vite's strictPort also closes the startup race.
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once("error", reject);
  probe.listen({ host, port, exclusive: true }, resolve);
});
await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
// A separate in-memory bundle exposes only real storage APIs to acceptance
// tests. Production assets contain no test hooks, endpoints, or debug globals.
const built = await build({
  configFile: false,
  build: {
    write: false,
    minify: false,
    lib: {
      entry: fileURLToPath(new URL("./storage-driver.ts", import.meta.url)),
      formats: ["es"],
      fileName: () => "storage-driver.js",
    },
  },
});
const bundle = Array.isArray(built) ? built[0] : built;
const entry = bundle.output.find((item) => item.type === "chunk" && item.isEntry);
if (!entry) throw new Error("Storage acceptance driver bundle is missing.");
const server = await preview({
  preview: { host, port, strictPort: true },
  plugins: [
    {
      name: "acceptance-storage-driver",
      configurePreviewServer(server) {
        server.middlewares.use((request, response, next) => {
          if (request.url !== "/__test__/storage-driver.js") return next();
          response.setHeader("Content-Type", "text/javascript");
          response.setHeader("Cache-Control", "no-store");
          response.end(entry.code);
        });
      },
    },
  ],
});
const address = server.httpServer.address();
if (!address || typeof address === "string" || address.address !== host || address.port !== port) {
  await new Promise((resolve) => server.httpServer.close(resolve));
  throw new Error("Production preview identity differs from the required dedicated listener.");
}
console.log(
  JSON.stringify({ portFreeBeforeStartup: true, origin: `http://${host}:${port}`, ownerPid: process.pid, address }),
);
