import type { Page } from "@playwright/test";
import fixture from "../fixtures/storage/studio-v2.json" with { type: "json" };
import { DATABASE, ORIGIN } from "./helpers";

interface HistoricalStore {
  name: string;
  keyPath: string | string[] | null;
  autoIncrement: boolean;
  indexes: Array<{ name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }>;
  keys: IDBValidKey[];
  values: unknown[];
}
export interface HistoricalDatabase {
  name: string;
  version: number;
  stores: HistoricalStore[];
}
export const historicalV2 = fixture.database as unknown as HistoricalDatabase;

export async function inspectDatabase(page: Page): Promise<HistoricalDatabase> {
  return page.evaluate(
    (name) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(Array.from(db.objectStoreNames), "readonly");
          const stores = Array.from(db.objectStoreNames).map((name) => {
            const store = tx.objectStore(name);
            return {
              name,
              keyPath: store.keyPath,
              autoIncrement: store.autoIncrement,
              indexes: Array.from(store.indexNames).map((name) => {
                const index = store.index(name);
                return { name, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry };
              }),
              keys: store.getAllKeys(),
              values: store.getAll(),
            };
          });
          tx.oncomplete = () => {
            resolve({
              name: db.name,
              version: db.version,
              stores: stores.map(({ keys, values, ...definition }) => ({
                ...definition,
                keys: keys.result,
                values: values.result,
              })),
            });
            db.close();
          };
          tx.onabort = () => {
            reject(tx.error);
            db.close();
          };
        };
      }),
    DATABASE,
  );
}

export async function seedHistoricalDatabase(page: Page, session?: unknown) {
  const fixtureUrl = ORIGIN + "/__test__/historical-v2";
  await page.route(fixtureUrl, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Historical fixture</title>" }),
  );
  await page.goto(fixtureUrl);
  await page.evaluate(
    (serialized) => {
      const { historical, session } = JSON.parse(serialized) as { historical: HistoricalDatabase; session?: unknown };
      return new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(historical.name, session ? 3 : 2);
        request.onupgradeneeded = () => {
          const db = request.result;
          for (const definition of historical.stores) {
            const store = db.createObjectStore(definition.name, {
              keyPath: definition.keyPath ?? undefined,
              autoIncrement: definition.autoIncrement,
            });
            for (const index of definition.indexes)
              store.createIndex(index.name, index.keyPath, { unique: index.unique, multiEntry: index.multiEntry });
          }
          if (session) {
            const store = db.createObjectStore("reviewSessions", { keyPath: "previewDigest" });
            store.createIndex("by-profile", "profileId");
            store.createIndex("by-state", "state");
            store.createIndex("by-updated-at", "updatedAt");
          }
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(Array.from(db.objectStoreNames), "readwrite");
          for (const definition of historical.stores)
            for (const value of definition.values) tx.objectStore(definition.name).add(value);
          if (session) tx.objectStore("reviewSessions").add(session);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            reject(tx.error);
            db.close();
          };
        };
      });
    },
    JSON.stringify({ historical: historicalV2, session }),
  );
}
