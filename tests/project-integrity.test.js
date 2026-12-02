import test from "node:test";
import assert from "node:assert/strict";
import {readdir, readFile, access} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));

test("alle relativen ES-Modulimporte zeigen auf vorhandene Dateien", async () => {
  const files = await readdir(path.join(root, "js"));
  for (const file of files.filter(name => name.endsWith(".js"))) {
    const source = await readFile(path.join(root, "js", file), "utf8");
    for (const [, specifier] of source.matchAll(/\bfrom\s+["'](\.[^"']+)["']/g)) {
      const localPath = specifier.split("?")[0];
      await assert.doesNotReject(access(path.resolve(root, "js", localPath)), `${file} imports missing ${localPath}`);
    }
  }
});

test("App-Shell enthält jedes direkt importierte App-Modul", async () => {
  const [app, worker] = await Promise.all([
    readFile(path.join(root, "js", "app.js"), "utf8"),
    readFile(path.join(root, "sw.js"), "utf8")
  ]);
  for (const [, specifier] of app.matchAll(/\bfrom\s+["'](\.[^"']+)["']/g)) {
    const modulePath = `./js/${specifier.split("?")[0].replace(/^\.\//, "")}`;
    assert.ok(worker.includes(`"${modulePath}?v=2.6.0"`), `Service Worker fehlt ${modulePath}`);
  }
});

test("Service-Worker-Cache wurde für das Audioformat-Fix aktualisiert", async () => {
  const worker = await readFile(path.join(root, "sw.js"), "utf8");
  assert.match(worker, /const CACHE_NAME = ["']myspotify-v24["'];/);
  assert.doesNotMatch(worker, /const CACHE_NAME = ["']myspotify-v23["'];/);
});

test("index.html hat keine doppelten IDs und 2.6.0-Metadaten", async () => {
  const [html, pkg, diagnose] = await Promise.all([
    readFile(path.join(root, "index.html"), "utf8"),
    readFile(path.join(root, "package.json"), "utf8"),
    readFile(path.join(root, "diagnose.html"), "utf8")
  ]);
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(([, id]) => id);
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  assert.deepEqual(duplicates, []);
  assert.equal(JSON.parse(pkg).version, "2.6.0");
  assert.match(diagnose, /Versionskennung: 2\.6\.0/);
});

test("alle statisch verwendeten App-IDs sind im HTML vorhanden", async () => {
  const [html, app] = await Promise.all([
    readFile(path.join(root, "index.html"), "utf8"),
    readFile(path.join(root, "js", "app.js"), "utf8")
  ]);
  const htmlIds = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(([, id]) => id));
  const appIds = new Set([...app.matchAll(/\bbyId\(["']([^"']+)["']\)/g)].map(([, id]) => id));
  assert.deepEqual([...appIds].filter(id => !htmlIds.has(id)), []);
});

test("Blob-URLs werden beim Verlassen nicht vorzeitig widerrufen", async () => {
  const app = await readFile(path.join(root, "js", "app.js"), "utf8");
  assert.doesNotMatch(app, /addEventListener\(["']beforeunload["'][\s\S]{0,180}revokeObjectURL/);
  assert.match(app, /objectUrlSignatures\.get\(song\.id\) !== signature/);
});
