// Análisis deportivo de una plantilla: necesidades, estatus y excedentes.
const C = require('./config');

const LINEA_DE = {};
for (const [linea, [pos]] of Object.entries(C.LINEAS)) pos.forEach(p => { LINEA_DE[p] = linea; });

const lineaDe = j => LINEA_DE[j.posicionPrincipal];
const nivelEsperado = club => 58 + (((club.reputacion || 45) - 45) * 0.55);

const jugadoresDeLinea = (plantilla, linea) => plantilla
    .filter(j => lineaDe(j) === linea)
    .sort((a, b) => b.valoracion - a.valoracion);

/** Necesidades ordenadas por urgencia (> 0). */
function necesidades(club, plantilla) {
    const nivel = nivelEsperado(club);
    return Object.entries(C.LINEAS).map(([linea, [posiciones, min, ideal, titulares]]) => {
        const propios = jugadoresDeLinea(plantilla, linea);
        const sanos = propios.filter(j => !j.estado?.lesion);
        const polivalentes = plantilla.filter(j => lineaDe(j) !== linea &&
            j.posicionesSecundarias?.some(p => posiciones.includes(p))).length;
        const efectivos = sanos.length + polivalentes * 0.5;
        const once = sanos.slice(0, titulares);
        const calidad = once.length ? once.reduce((s, j) => s + j.valoracion, 0) / once.length : nivel - 15;

        let urgencia = Math.max(0, min - efectivos) * 35 + Math.max(0, ideal - efectivos) * 8;
        urgencia += Math.max(0, nivel - calidad) * 3;
        if (once.some(j => j.edad >= 32)) urgencia += 8;

        return { linea, posiciones, urgencia, falta: efectivos < min, calidad, nivel };
    }).filter(n => n.urgencia > 0).sort((a, b) => b.urgencia - a.urgencia);
}

/** Importancia real del jugador dentro de su club (independiente de la etiqueta guardada). */
function estatus(j, plantilla) {
    const linea = lineaDe(j);
    if (!linea) return j.rolEquipo || 'suplente';
    const titulares = C.LINEAS[linea][3];
    const puesto = jugadoresDeLinea(plantilla, linea).findIndex(x => String(x._id) === String(j._id));
    const mejores = plantilla.map(x => x.valoracion).sort((a, b) => b - a);

    if (puesto > -1 && puesto < titulares) return j.valoracion >= (mejores[2] ?? 0) ? 'clave' : 'importante';
    if (j.edad <= 21 && (j.potencial || 0) - j.valoracion >= 6) return 'promesa';
    if (puesto > -1 && puesto <= titulares) return 'suplente';
    return 'reserva';
}

/** Rol que le correspondería a un recién llegado. */
function rolNatural(j, plantilla) {
    const otros = plantilla.filter(x => String(x._id) !== String(j._id));
    return estatus(j, [...otros, j]);
}

module.exports = { lineaDe, nivelEsperado, necesidades, estatus, rolNatural, jugadoresDeLinea };
