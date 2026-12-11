'use strict';
/**
 * Construcción de bombos por fuerza (reputación/coeficiente).
 * equipos: [{ id, pais, fuerza }]. Los `forzadosBombo1` (p.ej. campeón vigente) entran
 * primero en el bombo 1 aunque su fuerza sea menor.
 */
function construirBombos(equipos, numBombos, { forzadosBombo1 = [] } = {}) {
    const n = equipos.length;
    if (n % numBombos !== 0) {
        const e = new Error(`bombos: ${n} equipos no se reparten en ${numBombos} bombos iguales`);
        e.code = 'BOMBOS_DESIGUALES'; throw e;
    }
    const tam = n / numBombos;
    const forzados = new Set(forzadosBombo1.map(String));
    const ordenados = equipos.slice().sort((a, b) =>
        (forzados.has(String(b.id)) - forzados.has(String(a.id))) ||
        (b.fuerza - a.fuerza) || String(a.id).localeCompare(String(b.id)));
    if (forzados.size > tam) { const e = new Error('bombos: más forzados que plazas en el bombo 1'); e.code = 'FORZADOS_EXCEDEN'; throw e; }
    return Array.from({ length: numBombos }, (_, b) => ordenados.slice(b * tam, (b + 1) * tam));
}
module.exports = { construirBombos };
