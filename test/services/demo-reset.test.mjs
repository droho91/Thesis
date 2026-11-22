import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, readFile, access, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assertUiStopped, resetDemoState } from "../../scripts/ops/demo/reset-state.mjs";

test("demo reset refuses to run while the UI port is listening", async t => {
  const server = createServer(socket => socket.end());
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(assertUiStopped(server.address().port), /Stop the demo UI/);
});

test("demo reset removes demo state while preserving keys and Evidence byte for byte", async t => {
  const root = await mkdtemp(join(tmpdir(), "thesis-reset-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, ".runtime/institutional-demo"), { recursive: true });
  await writeFile(join(root, ".runtime/institutional-demo/journal.json"), "old");
  await writeFile(join(root, ".runtime/institutional-deployment.json"), "old");
  await writeFile(join(root, ".runtime/institutional-demo-state.json"), "old");
  const retained = [
    ".runtime/institutional-attestor-secrets.json",
    ".runtime/evidence/runtime-evidence-summary.json",
    ".runtime/evidence/institutional-deployment.json",
    ".runtime/evidence/institutional-integration-report.json",
    ".runtime/evidence/besu-qbft-fault-report.json",
    ".runtime/evidence/security-scenarios.json",
    ".runtime/institutional-integration/recorded-run/relay-journal.json",
    ".runtime/institutional-integration-report.json",
  ];
  const recorded = Buffer.from(JSON.stringify({ status: "passed", provenance: { git: { commit: "recorded-commit" } } }));
  for (const path of retained) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), recorded);
  }
  await resetDemoState(root, { check: async () => {}, log() {} });
  await assert.rejects(access(join(root, ".runtime/institutional-demo")), { code: "ENOENT" });
  await assert.rejects(access(join(root, ".runtime/institutional-deployment.json")), { code: "ENOENT" });
  await assert.rejects(access(join(root, ".runtime/institutional-demo-state.json")), { code: "ENOENT" });
  for (const path of retained) assert.deepEqual(await readFile(join(root, path)), recorded, path);
});

test("demo reset validates all paths before deleting through a redirected runtime", async t => {
  const root = await mkdtemp(join(tmpdir(), "thesis-reset-root-"));
  const outside = await mkdtemp(join(tmpdir(), "thesis-reset-outside-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); });
  await writeFile(join(outside, "institutional-deployment.json"), "keep");
  await symlink(outside, join(root, ".runtime"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(resetDemoState(root, { check: async () => {}, log() {} }), /outside the workspace/);
  assert.equal(await readFile(join(outside, "institutional-deployment.json"), "utf8"), "keep");
});
