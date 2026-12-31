"use strict";

// Carregado por run.cjs antes dos scripts do upstream: para quem consulta o planner, arquivo com nome de segredo
// não é revisado. Assim cross-unit --history não mostra o diff antigo de um arquivo de segredo.
const planner = require("../unit-review/plan-units.cjs");
const { isSecretFile } = require("./run.cjs");

const { roleOfPath } = planner;
planner.roleOfPath = (f) => (isSecretFile(f) ? { review: false, reason: "secret file name" } : roleOfPath(f));
