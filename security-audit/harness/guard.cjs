"use strict";

// Carregado por run.cjs antes de cross-unit: para quem consulta o planner, arquivo com nome de segredo não existe
// na lista nem é revisado. Assim ele não entra pelos documentos lidos na rodada 1 nem pelo diff antigo de --history.
const planner = require("../unit-review/plan-units.cjs");
const { isSecretFile, pointsToSecret } = require("./run.cjs");

const { listFiles, roleOfPath } = planner;
const told = new Set();
planner.roleOfPath = (f) => (isSecretFile(f) ? { review: false, reason: "secret file name" } : roleOfPath(f));
planner.listFiles = (repo) => {
  const listed = listFiles(repo);
  const secret = new Set(listed.files.filter((f) => pointsToSecret(repo, f)));
  for (const f of secret) {
    if (!told.has(f)) process.stderr.write(`run.cjs: arquivo com nome de segredo fora da revisão; registre-o como não lido: ${JSON.stringify(f)}\n`);
    told.add(f);
  }
  return { ...listed, files: listed.files.filter((f) => !secret.has(f)) };
};
