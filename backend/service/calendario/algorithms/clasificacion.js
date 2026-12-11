'use strict';
/**
 * Clasificaciones a partir de partidos jugados. Desempate: puntos, diferencia, goles a favor, victorias,
 * goles a favor fuera y, por último, un hash con semilla (determinista, sin sesgo a favor de nadie).
 * [REVISAR] los criterios oficiales (enfrentamiento directo, coeficientes...) no están todos implementados.
 */
const { hashString } = require('../core/prng');

function estadisticas(partidos, ids) {
    const m = new Map(ids.map(id => [String(id), { id: String(id), pj: 0, pg: 0, pe: 0, pp: 0, gf: 0, gc: 0, dg: 0, pts: 0, gfFuera: 0 }]));
    for (const p of partidos) {
        if (!p.jugado) continue;
        const l = m.get(String(p.local)), v = m.get(String(p.visitante));
        if (!l || !v) continue;
        l.pj++; v.pj++; l.gf += p.golesLocal; l.gc += p.golesVisitante; v.gf += p.golesVisitante; v.gc += p.golesLocal; v.gfFuera += p.golesVisitante;
        if (p.golesLocal > p.golesVisitante) { l.pg++; v.pp++; l.pts += 3; }
        else if (p.golesLocal < p.golesVisitante) { v.pg++; l.pp++; v.pts += 3; }
        else { l.pe++; v.pe++; l.pts++; v.pts++; }
    }
    for (const s of m.values()) s.dg = s.gf - s.gc;
    return [...m.values()];
}

function ordenar(stats, semilla) {
    return stats.slice().sort((a, b) => b.pts - a.pts || b.dg - a.dg || b.gf - a.gf || b.pg - a.pg || b.gfFuera - a.gfFuera ||
        hashString(`${semilla}:${a.id}`) - hashString(`${semilla}:${b.id}`));
}

/** Liga única (fase de liga suiza): devuelve stats ordenadas con .posicion (1..N). */
function clasificacionUnica(partidos, ids, semilla = 1) {
    return ordenar(estadisticas(partidos, ids), semilla).map((s, i) => ({ ...s, posicion: i + 1 }));
}

/** grupos: [{ grupo:'A', equipos:[ids] }] -> { A:[stats ordenadas con .posicion], ... } */
function clasificacionGrupos(partidos, grupos, semilla = 1) {
    const out = {};
    for (const g of grupos) {
        const ps = partidos.filter(p => p.grupo === g.grupo);
        out[g.grupo] = ordenar(estadisticas(ps, g.equipos), `${semilla}:${g.grupo}`).map((s, i) => ({ ...s, posicion: i + 1, grupo: g.grupo }));
    }
    return out;
}

/** Ordena una lista mixta de clasificados (p. ej. todos los primeros) con los mismos criterios. */
const ordenarGlobal = (lista, semilla = 1) => ordenar(lista, semilla);

module.exports = { estadisticas, clasificacionUnica, clasificacionGrupos, ordenarGlobal };
