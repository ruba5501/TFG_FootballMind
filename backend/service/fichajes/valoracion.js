const C = require('./config');
const { mesesHasta } = require('./calendario');
const { clamp, interpolar, redondear } = require('./utils');

const PESO_POSICION = { POR: 0.85, LD: 0.93, LI: 0.93, CAD: 0.93, CAI: 0.93, DFC: 0.95, MCD: 0.98, DC: 1.12, ED: 1.1, EI: 1.1, MCO: 1.08, SD: 1.05 };

/** 0.75 (liga modesta) .. 1.25 (liga top), usando la reputación media de la liga. */
const factorLiga = repLiga => 0.75 + clamp(repLiga ?? 50, 0, 100) / 200;

function valorDeMercado(j, { fecha, repLiga }) {
    const { base, pendiente, mediaRef, minimo } = C.VALOR;
    let v = base * Math.exp(pendiente * ((j.valoracion || 50) - mediaRef));

    v *= interpolar(C.CURVA_EDAD, j.edad);
    if (j.edad < 27) {
        const margen = Math.max(0, (j.potencial || 0) - (j.valoracion || 0));
        v *= Math.min(2.5, 1 + margen * 0.1 * (27 - j.edad) / 10);
    }
    if (j.finContrato) v *= interpolar(C.CURVA_CONTRATO, Math.max(0, mesesHasta(fecha, j.finContrato)));

    const forma = j.estado?.forma ?? 80, rend = j.estado?.rendimiento ?? 75;
    v *= clamp(1 + (forma - 85) * 0.002 + (rend - 78) * 0.006, 0.8, 1.2);
    if (j.estado?.lesion) v *= 0.8;

    v *= factorLiga(repLiga) * (PESO_POSICION[j.posicionPrincipal] || 1);

    // La cláusula actúa como techo: nadie paga más de lo que obliga a vender.
    const clausula = j.mercado?.clausulaRescision || 0;
    if (clausula > 0) v = Math.min(v, clausula);

    return redondear(Math.max(minimo, v));
}

function sueldoDeReferencia(j, repLiga) {
    const { base, pendiente, minimo } = C.SUELDO;
    return redondear(Math.max(minimo, base * Math.exp(pendiente * ((j.valoracion || 50) - 55)) * factorLiga(repLiga)));
}

/** Lo que el jugador considera un sueldo justo para cambiar de club. */
function sueldoDemandado(j, repLigaDestino) {
    const mercado = sueldoDeReferencia(j, repLigaDestino);
    const actual = j.salario || 0;
    // Si no tiene sueldo, manda el mercado; si lo tiene, pide mejora sin desplomarse.
    return redondear(Math.max(actual * (j.clubActual ? 1.1 : 0.85), mercado * 0.85));
}

module.exports = { valorDeMercado, sueldoDeReferencia, sueldoDemandado, factorLiga };
