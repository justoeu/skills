"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { EXIT_SECRETS, isSecretFile } = require("./run.cjs");

const VALUE = "valor-ficticio-123";
const run = (cwd, ...args) => spawnSync(process.execPath, [path.join(__dirname, "run.cjs"), ...args], { cwd, encoding: "utf8" });

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "harness-run-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, "repo");
  const write = (file, body) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), body);
  };
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  const commit = (message = "x") => { git("add", "-A"); git("commit", "-qm", message); };
  write("src/app.js", "module.exports = 1;\n");
  write("config/app.yaml", "debug: true\n");
  git("init", "-q", "-b", "main");
  return { base, repo, write, commit, out: path.join(base, "plan") };
}

const written = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath, e.name), "utf8")).join("\n");

test("plan-units não copia arquivo de segredo, rastreado ou não, e diz quais ficaram de fora", (t) => {
  const f = fixture(t);
  f.write("deploy/.env", `TOKEN=${VALUE}\n`);
  f.write("k8s/secrets.yaml", `token: ${VALUE}\n`);
  f.commit();
  f.write(".env.local", `TOKEN=${VALUE}\n`);
  const r = run(f.repo, "plan-units", "--repo", ".", "--out", f.out);
  assert.equal(r.status, 0, r.stderr);
  const text = written(f.out);
  assert.match(text, /src\/app\.js/);
  assert.match(text, /debug: true/);
  assert.ok(!text.includes(VALUE), "o valor não pode chegar ao pacote");
  for (const name of ["deploy/.env", "k8s/secrets.yaml", ".env.local"]) assert.ok(r.stderr.includes(name), name);
  assert.ok(!r.stderr.includes(VALUE));
});

test("escopo que aponta para o arquivo de segredo não o traz de volta", (t) => {
  const f = fixture(t);
  f.write("deploy/.env", `TOKEN=${VALUE}\n`);
  f.commit();
  run(f.repo, "plan-units", "--repo", ".", "--out", f.out, "--scope", "deploy/.env", "--scope", "src");
  assert.ok(!written(f.out).includes(VALUE));
});

test("escopo do baseline é mantido", (t) => {
  const f = fixture(t);
  f.write("deploy/.env", `TOKEN=${VALUE}\n`);
  f.commit();
  const { prepare } = require("./run.cjs");
  const baseline = path.join(f.base, "baseline.json");
  fs.writeFileSync(baseline, JSON.stringify({ scope: ["src", "!src/gerado"] }));
  const { args } = prepare("plan-units", ["--repo", f.repo, "--out", f.out, "--baseline", baseline]);
  assert.deepEqual(args.slice(6), ["--scope", "src", "--exclude", "src/gerado", "--exclude", "deploy/.env"]);
});

test("advise roda com as exclusões", (t) => {
  const f = fixture(t);
  f.write(".env", `TOKEN=${VALUE}\n`);
  f.commit();
  const r = run(f.repo, "advise", "--repo", ".");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!`${r.stdout}${r.stderr}`.includes(VALUE));
  assert.match(r.stderr, /\.env/);
});

test("build-packet recusa mudança em arquivo de segredo e não grava nada; sem ele, grava", (t) => {
  const f = fixture(t);
  f.commit();
  f.write("src/app.js", "module.exports = 2;\n");
  f.commit();
  const out = path.join(f.base, "packet.md");
  const args = ["build-packet", "--repo", ".", "--base", "HEAD~1", "--out", out];
  assert.equal(run(f.repo, ...args).status, 0);
  fs.rmSync(out);
  f.write("deploy/.env", `TOKEN=${VALUE}\n`);
  f.commit();
  const r = run(f.repo, ...args);
  assert.equal(r.status, EXIT_SECRETS, r.stderr);
  assert.match(r.stderr, /deploy\/\.env/);
  assert.ok(!r.stderr.includes(VALUE) && !fs.existsSync(out));
});

test("link simbólico ainda para o planner; comando ou opção inválida falha", (t) => {
  const f = fixture(t);
  fs.symlinkSync(os.tmpdir(), path.join(f.repo, "atalho"));
  f.commit();
  assert.equal(run(f.repo, "plan-units", "--repo", ".", "--out", f.out).status, 11);
  assert.equal(run(f.repo, "outro").status, 2);
  assert.equal(run(f.repo, "plan-units", "--nao-existe").status, 2);
});

test("exemplo e código-fonte continuam na revisão", () => {
  for (const f of [".env.example", ".env.d.ts", "src/secrets.ts", "src/secrets/index.ts", "docs/credentials.md", "config/app.yaml", ".github/workflows/secret-scan.yml", "id_rsa.pub", "secrets.schema.json", "design/tokens.json"]) assert.equal(isSecretFile(f), false, f);
  for (const f of [
    ".env", ".env-prod", "prod.env", "a/id_ed25519", "id_rsa.bak", "x/credentials.json", "tls/a.pem", "AuthKey_X.p8", ".npmrc", ".yarnrc.yml",
    "config/secrets.prod.yaml", "config/credentials.prod.json", "k8s/db-secret.prod.yaml", "secrets/prod/db.yaml", "infra/terraform.tfvars.json",
    "accessKeys.csv", "rootkey.csv", "config/secrets.eu.yaml", "config/secrets.enc.yaml", "config/app-secrets-v2.yaml", "config/passwords.yaml", "service-account-prod.json",
  ]) assert.equal(isSecretFile(f), true, f);
});

test("link de nome comum para um arquivo de segredo também fica de fora", (t) => {
  const f = fixture(t);
  f.write("deploy/.env", `TOKEN=${VALUE}\n`);
  fs.symlinkSync("../deploy/.env", path.join(f.repo, "config/settings.ini"));
  f.commit();
  const r = run(f.repo, "plan-units", "--repo", ".", "--out", f.out, "--accept-symlinks");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!written(f.out).includes(VALUE));
  assert.match(r.stderr, /settings\.ini/);
});

test("histórico: o diff antigo de um arquivo de segredo não entra no prompt", (t) => {
  const f = fixture(t);
  f.write("deploy/.env", `TOKEN=${VALUE}\n`);
  f.commit();
  f.write("deploy/.env", "TOKEN=\n");
  f.write("src/app.js", "module.exports = 3;\n");
  f.commit("fix: prevent leaked token");
  const report = path.join(f.base, "findings.json");
  fs.writeFileSync(report, JSON.stringify({ findings: [] }));
  const r = run(f.repo, "cross-unit", "--report", report, "--out", f.out, "--repo", ".", "--history");
  assert.equal(r.status, 0, r.stderr);
  const text = written(f.out);
  assert.match(text, /prevent leaked token/);
  assert.match(text, /module\.exports = 3/);
  assert.ok(!text.includes(VALUE));
});

test("rodada 1 de cross-unit não lê documento com nome de segredo", (t) => {
  const f = fixture(t);
  f.write("docs/credentials.txt", `The admin password must always be ${VALUE} on every host.\n`);
  f.write("docs/security.md", "Every request must always be authorized by the session token.\n");
  f.commit();
  assert.equal(run(f.repo, "plan-units", "--repo", ".", "--out", f.out).status, 0);
  const report = path.join(f.base, "findings.json");
  fs.writeFileSync(report, JSON.stringify({ findings: [] }));
  const out = path.join(f.base, "round1");
  const r = run(f.repo, "cross-unit", "--report", report, "--plan", path.join(f.out, "plan.json"), "--out", out, "--repo", ".");
  assert.equal(r.status, 0, r.stderr);
  assert.match(written(out), /authorized by the session/);
  assert.ok(!written(out).includes(VALUE));
  assert.match(r.stderr, /credentials\.txt/);
});

test("build-packet: segredo que só teria o nome no pacote não impede a revisão; com o sim do usuário, segue", (t) => {
  const f = fixture(t);
  f.commit();
  f.write("src/app.js", "module.exports = 2;\n");
  f.write("tests/fixtures/ca.pem", `${VALUE}\n`);
  f.commit();
  const out = path.join(f.base, "packet.md");
  const args = ["build-packet", "--repo", ".", "--base", "HEAD~1", "--out", out];
  const r = run(f.repo, ...args);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.readFileSync(out, "utf8").includes(VALUE));
  assert.match(r.stderr, /ca\.pem/);
  f.write("deploy/.env", `TOKEN=${VALUE}\n`);
  f.commit();
  assert.equal(run(f.repo, ...args).status, EXIT_SECRETS);
  assert.equal(run(f.repo, ...args, "--user-allowed-secrets").status, 0);
});
