import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const scripts = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-regression-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function put(dir, file, value) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
}
function run(script, args, cwd) {
  return spawnSync(process.execPath, [path.join(scripts, script), ...args], {
    cwd,
    encoding: "utf8",
  });
}
const f = (extra = {}) => ({
  agent: "Sentinel",
  domain: "security",
  title: "owner guard",
  path: "src/auth.js",
  line: 1,
  severity: "HIGH",
  confidence: "high",
  ...extra,
});
test("invalid agent preserves prior aggregate and reports failure", (t) => {
  const d = fixture(t);
  put(d, "FINDINGS.json", [f({ id: "SEC-SEN-001" })]);
  fs.writeFileSync(path.join(d, "agent-sentinel.json"), '{"findings":[');
  const before = fs.readFileSync(path.join(d, "FINDINGS.json"), "utf8");
  const r = run("merge-findings.mjs", ["--dir", d], d);
  assert.notEqual(r.status, 0);
  assert.equal(fs.readFileSync(path.join(d, "FINDINGS.json"), "utf8"), before);
});
test("single object agent output follows the documented surface schema", (t) => {
  const d = fixture(t);
  put(d, "agent-lyra.json", f({ agent: "Lyra" }));
  const r = run("merge-findings.mjs", ["--dir", d], d);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(d, "FINDINGS.json"))).length,
    1,
  );
});
test("assigned IDs are reserved before generating missing IDs", (t) => {
  const d = fixture(t);
  put(d, "agent-sentinel.json", [
    f({ id: "SEC-SEN-001" }),
    f({ path: "src/admin.js" }),
  ]);
  const r = run("merge-findings.mjs", ["--dir", d], d);
  assert.equal(r.status, 0, r.stderr);
  const rows = JSON.parse(fs.readFileSync(path.join(d, "FINDINGS.json")));
  assert.equal(new Set(rows.map((x) => x.id)).size, 2);
});
test("directory scope measures actual source and invalid scope fails strict", (t) => {
  const d = fixture(t);
  fs.mkdirSync(path.join(d, "src"));
  fs.writeFileSync(
    path.join(d, "src/rules.js"),
    "export function rules(x) {\n" +
      Array.from({ length: 20 }, (_, i) => ` if (x===${i}) return ${i};`).join(
        "\n",
      ) +
      "\n}\n",
  );
  const r = run(
    "measure-quality.mjs",
    ["--root", d, "--scope", "src", "--strict"],
    d,
  );
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(r.stdout);
  assert.equal(m.files_scanned, 1);
  assert.equal(m.hotspots[0].cyclomatic, 21);
  assert.notEqual(
    run(
      "measure-quality.mjs",
      ["--root", d, "--scope", "missing", "--strict"],
      d,
    ).status,
    0,
  );
});
test("legacy progress never advertises verified completion", (t) => {
  const d = fixture(t);
  put(d, "FINDINGS.json", [f({ id: "SEC-SEN-001", status: "resolved" })]);
  const r = run("sync-progress.mjs", ["--dir", d, "--refresh"], d);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(
    fs.readFileSync(path.join(d, "REPORT.md"), "utf8"),
    /✅ COMPLETE/,
  );
});

const rowsOf = (d) =>
  JSON.parse(fs.readFileSync(path.join(d, "FINDINGS.json")));
test("distinct packages, advisories and unlined defects are not collapsed", (t) => {
  const d = fixture(t);
  const dep = { agent: "Prism", domain: "deps", path: "package.json", line: 0 };
  put(d, "agent-prism.json", [
    f({ ...dep, category: "outdated_stable", package: "a", title: "a old" }),
    f({ ...dep, category: "outdated_stable", package: "b", title: "b old" }),
    f({ ...dep, category: "cve", package: "a", title: "CVE-2026-0001" }),
    f({ ...dep, category: "cve", package: "a", title: "CVE-2026-0002" }),
  ]);
  put(d, "agent-sentinel.json", [
    f({ category: "authz", line: 0, title: "GET orders" }),
    f({ category: "authz", line: 0, title: "DELETE users" }),
    f({ category: "authz", line: 9, title: "first", severity: "MEDIUM" }),
    f({ category: "authz", line: 9, title: "second" }),
  ]);
  const r = run("merge-findings.mjs", ["--dir", d], d);
  assert.equal(r.status, 0, r.stderr);
  const rows = rowsOf(d);
  assert.equal(rows.length, 7);
  const kept = rows.find((x) => x.line === 9);
  assert.equal(kept.title, "second");
  assert.deepEqual(
    kept.merged_from.map((m) => m.title),
    ["first"],
  );
});
test("an id reused by the agent for another defect inherits nothing and hides nothing", (t) => {
  const d = fixture(t);
  const old = { id: "SEC-SEN-001", category: "authz", line: 0 };
  put(d, "FINDINGS.json", [
    f({ ...old, title: "old words", status: "resolved", resolved_test: "t" }),
  ]);
  put(d, "agent-sentinel.json", [f({ ...old, title: "new words" })]);
  const r = run("merge-findings.mjs", ["--dir", d], d);
  assert.equal(r.status, 0, r.stderr);
  const rows = rowsOf(d);
  assert.deepEqual(
    rows.map((x) => [x.title, x.status, x.id === "SEC-SEN-001"]).sort(),
    [
      ["new words", "OPEN", false],
      ["old words", "resolved", true],
    ],
  );
  // The panel numbers by position: a new candidate first moves the old one.
  put(d, "agent-sentinel.json", [
    f({ ...old, title: "third" }),
    f({ ...old, id: "SEC-SEN-002", title: "old words" }),
  ]);
  const again = run("merge-findings.mjs", ["--dir", d], d);
  assert.equal(again.status, 0, again.stderr);
  const after = rowsOf(d);
  assert.equal(after.find((x) => x.title === "old words").id, "SEC-SEN-001");
  assert.equal(new Set(after.map((x) => x.id)).size, 3);
});
test("advisories outside CVE, packages without a field and a grown closed finding", (t) => {
  const d = fixture(t);
  const cve = { agent: "Prism", domain: "deps_best_practices", path: "Cargo.lock", line: 1, category: "cve" };
  const imports = { agent: "Mirage", domain: "imports", path: "package.json", line: 1, category: "unused-dependency" };
  put(d, "agent-prism.json", [
    f({ ...cve, package: "a", advisory: "RUSTSEC-2026-0001", title: "x" }),
    f({ ...cve, package: "a", advisory: "RUSTSEC-2026-0002", title: "x" }),
    f({ ...cve, title: "CVE-2026-0003" }),
    f({ ...cve, title: "CVE-2026-0004" }),
    f({ ...cve, package: "b", advisory: "GHSA-aaaa-bbbb-cccc", title: "bypass of CVE-2020-0001" }),
    f({ ...cve, package: "b", advisory: "GHSA-dddd-eeee-ffff", title: "bypass of CVE-2020-0001" }),
  ]);
  put(d, "agent-mirage.json", [
    f({ ...imports, title: "left unused" }),
    f({ ...imports, title: "right unused" }),
  ]);
  assert.equal(run("merge-findings.mjs", ["--dir", d], d).status, 0);
  assert.equal(rowsOf(d).length, 8);
  const e = fixture(t);
  put(e, "FINDINGS.json", [
    f({ id: "SEC-SEN-001", category: "authz", title: "A", status: "refuted", disposition_reason: "guard" }),
  ]);
  put(e, "agent-sentinel.json", [f({ category: "authz", title: "A" })]);
  run("merge-findings.mjs", ["--dir", e], e);
  assert.equal(rowsOf(e)[0].status, "refuted");
  const refuted = fs.readFileSync(path.join(e, "FINDINGS.json"), "utf8");
  put(e, "agent-sentinel.json", [f({ category: "authz", title: "other defect, same line" })]);
  run("merge-findings.mjs", ["--dir", e], e);
  assert.equal(rowsOf(e)[0].status, "OPEN");
  fs.writeFileSync(path.join(e, "FINDINGS.json"), refuted);
  put(e, "agent-sentinel.json", [
    f({ category: "authz", title: "A" }),
    f({ category: "authz", title: "B" }),
  ]);
  const r2 = run("merge-findings.mjs", ["--dir", e], e);
  assert.equal(rowsOf(e)[0].status, "OPEN");
  assert.match(r2.stderr, /merged_from/);
});

test("a closed finding survives rewording and regrouping, and reopens on a new or worse defect", (t) => {
  const d = fixture(t);
  const close = (rows) => put(d, "FINDINGS.json", rows.map((x) => ({ ...x, status: "accepted", disposition_reason: "why" })));
  const merge = (...rows) => {
    put(d, "agent-sentinel.json", rows);
    const r = run("merge-findings.mjs", ["--dir", d], d);
    assert.equal(r.status, 0, r.stderr);
    return { rows: rowsOf(d), stderr: r.stderr };
  };
  const a = f({ category: "authz", title: "A", severity: "MEDIUM" });
  const b = f({ category: "authz", title: "B", severity: "MEDIUM" });
  close(merge(a, b).rows);
  for (const again of [[b, a], [b], [a], [{ ...a, title: "a " }]])
    assert.deepEqual(merge(...again).rows.map((x) => [x.status, x.disposition_reason]), [["accepted", "why"]]);
  assert.match(merge({ ...a, evidence: "another route" }).stderr, /evidence changed/);
  const worse = merge({ ...a, severity: "CRITICAL" });
  assert.equal(worse.rows[0].status, "OPEN");
  assert.match(worse.stderr, /reopened.*why/);

  const e = { category: "cve", domain: "deps_best_practices", path: "package-lock.json", package: "lib-x", advisory: "GHSA-aaaa-bbbb-cccc", severity: "MEDIUM" };
  put(d, "FINDINGS.json", []);
  close(merge(f({ ...e, title: "old words" })).rows);
  assert.equal(merge(f({ ...e, title: "new words" })).rows[0].status, "accepted");
});
