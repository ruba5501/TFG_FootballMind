'use strict';
/**
 * Sorteo de fase de grupos por bombos (Libertadores/Sudamericana y formatos similares).
 * Un equipo de cada bombo por grupo; máx. `maxMismoPais` del mismo país por grupo.
 * Reinicios con semilla; si es matemáticamente imposible lo detecta y lo explica.
 */
const { crearPRNG } = require('../core/prng');
const { construirBombos } = require('./bombos');
const { generarRoundRobin } = require('./roundRobin');

function sortearGrupos(equipos, { numGrupos = 8, tamGrupo = 4, maxMismoPais = 1, semilla = Date.now(), maxReinicios = 500, forzadosBombo1 = [] } = {}) {
    if (equipos.length !== numGrupos * tamGrupo) throw Object.assign(new Error(`grupos: ${equipos.length} equipos != ${numGrupos}x${tamGrupo}`), { code: 'CONFIG' });
    const cuenta = {}; equipos.forEach(e => { cuenta[e.pais] = (cuenta[e.pais] || 0) + 1; });
    for (const [p, c] of Object.entries(cuenta)) {
        if (c > numGrupos * maxMismoPais) throw Object.assign(new Error(`grupos: ${p} tiene ${c} equipos y solo caben ${numGrupos * maxMismoPais}`), { code: 'INFACTIBLE_PAIS' });
    }
    const bombos = construirBombos(equipos, tamGrupo, { forzadosBombo1 });
    const base = crearPRNG(semilla);

    for (let r = 0; r < maxReinicios; r++) {
        const prng = base.fork(r);
        const grupos = Array.from({ length: numGrupos }, () => ({ equipos: [], paises: {} }));
        let fallo = false;
        for (const bombo of bombos) {
            // equipos de países más repetidos primero (más restringidos)
            const orden = prng.shuffle(bombo).sort((a, b) => cuenta[b.pais] - cuenta[a.pais]);
            const usado = new Set();
            const asignar = (i) => {
                if (i === orden.length) return true;
                const e = orden[i];
                for (const gi of prng.shuffle(grupos.map((_, k) => k))) {
                    if (usado.has(gi)) continue;
                    const g = grupos[gi];
                    if ((g.paises[e.pais] || 0) >= maxMismoPais) continue;
                    usado.add(gi); g.equipos.push(e); g.paises[e.pais] = (g.paises[e.pais] || 0) + 1;
                    if (asignar(i + 1)) return true;
                    usado.delete(gi); g.equipos.pop(); g.paises[e.pais]--;
                }
                return false;
            };
            if (!asignar(0)) { fallo = true; break; }
        }
        if (!fallo) return grupos.map((g, i) => ({ grupo: String.fromCharCode(65 + i), equipos: g.equipos.map(e => e.id) }));
    }
    throw Object.assign(new Error('grupos: sin solución tras los reinicios'), { code: 'SIN_SOLUCION' });
}

/** Calendario de cada grupo: doble vuelta con la misma lógica asimétrica de la liga. */
function fixturesGrupos(grupos, { semilla = Date.now(), vueltas = 2 } = {}) {
    const base = crearPRNG(semilla), out = [];
    for (const g of grupos) {
        const rr = generarRoundRobin(g.equipos, { vueltas, semilla: base.int(2 ** 31), gapMin: 2 });
        for (const j of rr.jornadas) for (const p of j.partidos) out.push({ grupo: g.grupo, jornada: j.jornada, local: p.local, visitante: p.visitante });
    }
    return out;
}

module.exports = { sortearGrupos, fixturesGrupos };
