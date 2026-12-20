'use strict';
/**
 * Utilidades PURAS (sin BD salvo `filialDe`) para el staff del filial / cantera.
 * El filial no tiene roles propios: usa los de ROLES con `cantidad(rep, esUsuario, true)`.
 * Los roles exclusivos de la matriz (directorDeportivo, directorFinanciero, jefeOjeadores, psicologo) devuelven 0.
 */
const ROLES = require('../config/roles');
const B = require('../config/balance');

const S = B.STAFF_FILIAL;
const DIA = 86_400_000;
const num = (x, d = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const idStr = (x) => String(x && x._id ? x._id : x);

/** Reputación con la que se genera/valora al staff de un filial (la de su matriz pesa, pero atenuada). */
const repEfectivaFilial = (filial, matriz) => Math.round(Math.max(num(filial && filial.reputacion), num(matriz && matriz.reputacion) * S.REP_FACTOR));

/** Tipos de empleado que puede tener un filial (cantidad > 0 con su reputación). */
const tiposDeFilial = (rep, esUsuario = false) => Object.keys(ROLES).filter((t) => ROLES[t].cantidad(rep, esUsuario, true) > 0);

/** { tipo: nº que le faltan } para un filial dado su staff actual (array de empleados con `.tipo`). */
function huecosFilial(rep, staff, { esUsuario = false } = {}) {
  const out = {};
  for (const t of Object.keys(ROLES)) {
    const objetivo = ROLES[t].cantidad(rep, esUsuario, true);
    const actuales = staff.filter((e) => e.tipo === t).length;
    if (objetivo > actuales) out[t] = objetivo - actuales;
  }
  return out;
}

/** Indemnización por despido: % del salario correspondiente a los meses restantes (máx. 12). */
function indemnizacion(emp, fecha) {
  const meses = Math.max(0, (+new Date(emp.finContrato) - +new Date(fecha)) / (30 * DIA));
  return Math.round(num(emp.salario) * Math.min(1, meses / 12) * S.INDEMNIZACION_PCT);
}

/** Filial de un club matriz (se prefiere el que juega liga a la cantera virtual). */
async function filialDe(Club, partidaId, matrizId) {
  const fs = await Club.find({ partidaId, clubMatriz: matrizId, esFilial: true }).select('_id nombre reputacion division pais esCanteraVirtual clubMatriz').lean();
  return fs.find((c) => !c.esCanteraVirtual) || fs[0] || null;
}

module.exports = { repEfectivaFilial, tiposDeFilial, huecosFilial, indemnizacion, filialDe, idStr };
