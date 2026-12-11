'use strict';
/**
 * Lógica pura de eliminatorias (copas nacionales y fases KO genéricas). Sin BD ni fechas.
 *  - estructuraRondas: rondas para N equipos (byes automáticos si N no es potencia de 2)
 *  - sortearRonda:    sorteo abierto o con cabezas de serie, con regla de localía
 *  - resolverLazo:    global ida/vuelta + penaltis; NUNCA decide un empate sin dato (devuelve pendiente)
 */
const { crearPRNG } = require('../core/prng');

const NOMBRES = { 2: 'Final', 4: 'Semifinales', 8: 'Cuartos de final', 16: 'Octavos de final',
    32: 'Dieciseisavos de final', 64: 'Treintaidosavos de final', 128: 'Ronda de 128' };
const potSup = n => { let p = 1; while (p < n) p *= 2; return p; };
const err = (code, msg) => Object.assign(new Error(msg), { code });

/** spec.legsPorClave: {sf:2, previa:1}  ·  spec.legsPorTamano: {4:2}  ·  por defecto 1 partido. */
function estructuraRondas(N, spec = {}) {
    if (!Number.isInteger(N) || N < 2) throw err('CONFIG', 'copa: se necesitan al menos 2 equipos');
    const P = potSup(N), byes = P - N, rondas = [];
    const legsDe = (tam, clave) => (spec.legsPorClave && spec.legsPorClave[clave]) || (spec.legsPorTamano && spec.legsPorTamano[tam]) || 1;
    if (byes > 0) rondas.push({ clave: 'previa', nombre: 'Ronda previa', tamano: 2 * N - P, legs: legsDe(0, 'previa'), esFinal: false, esPrevia: true });
    for (let s = byes > 0 ? P / 2 : P; s >= 2; s /= 2)
        rondas.push({ clave: `r${s}`, nombre: NOMBRES[s] || `Ronda de ${s}`, tamano: s, legs: legsDe(s, `r${s}`), esFinal: s === 2, esPrevia: false });
    return { rondas, byes, tamanoCuadro: P };
}

const mejorQue = (a, b) => (a.division ?? 1) - (b.division ?? 1) || (b.fuerza ?? 0) - (a.fuerza ?? 0) || String(a.id).localeCompare(String(b.id));

/** Los `byes` mejores (división, luego fuerza) pasan directamente a la ronda siguiente. */
function asignarByes(equipos, byes) {
    const ord = equipos.slice().sort(mejorQue);
    return { exentos: ord.slice(0, byes), juegan: ord.slice(byes) };
}

/**
 * @returns lazos [{ llave, a, b, local1, visitante1 }]  (a/b ids; local1 = anfitrión del 1er partido)
 *   modo 'cabezas': mitad superior (cabezas) vs mitad inferior; el no cabeza recibe primero.
 *   localia 'menor_categoria' (1 partido): hace de local el de peor división; empate => el primero sorteado.
 */
function sortearRonda(equipos, { modo = 'abierto', localia = 'menor_categoria', legs = 1, semilla }) {
    if (equipos.length % 2 !== 0) throw err('IMPAR', `copa: ronda con número impar de equipos (${equipos.length})`);
    const prng = crearPRNG(semilla);
    let pares;
    if (modo === 'cabezas') {
        const ord = equipos.slice().sort(mejorQue), mitad = ord.length / 2;
        const cabezas = ord.slice(0, mitad), resto = prng.shuffle(ord.slice(mitad));
        pares = cabezas.map((c, i) => [resto[i], c]);              // [no cabeza, cabeza]
    } else {
        const bar = prng.shuffle(equipos);
        pares = []; for (let i = 0; i < bar.length; i += 2) pares.push([bar[i], bar[i + 1]]);
    }
    return pares.map(([x, y], i) => {
        let local1 = x, vis1 = y;
        if (legs === 1 && localia === 'menor_categoria' && (y.division ?? 1) > (x.division ?? 1)) { local1 = y; vis1 = x; }
        return { llave: `L${i}`, a: x.id, b: y.id, local1: local1.id, visitante1: vis1.id };
    });
}

/**
 * @param lazo   { a, b }
 * @param partidos jugados del lazo [{ leg, local, visitante, golesLocal, golesVisitante, jugado, ganadorPenaltis }]
 * @returns { estado:'pendiente'|'necesitaPenaltis'|'resuelto', ganador, via, global }
 */
function resolverLazo(lazo, partidos) {
    if (partidos.some(p => !p.jugado)) return { estado: 'pendiente' };
    const g = { [lazo.a]: 0, [lazo.b]: 0 };
    for (const p of partidos) { g[p.local] += p.golesLocal; g[p.visitante] += p.golesVisitante; }
    const global = [g[lazo.a], g[lazo.b]];
    if (g[lazo.a] !== g[lazo.b]) return { estado: 'resuelto', ganador: g[lazo.a] > g[lazo.b] ? lazo.a : lazo.b, via: 'global', global };
    const ultimo = partidos.slice().sort((x, y) => y.leg - x.leg)[0];
    const gp = ultimo.ganadorPenaltis ? String(ultimo.ganadorPenaltis) : null;
    if (!gp) return { estado: 'necesitaPenaltis', global };
    if (gp !== String(lazo.a) && gp !== String(lazo.b)) throw err('PENALTIS_INVALIDO', `ganadorPenaltis ${gp} no pertenece al cruce ${lazo.a}-${lazo.b}`);
    return { estado: 'resuelto', ganador: gp === String(lazo.a) ? lazo.a : lazo.b, via: 'penaltis', global };
}

module.exports = { estructuraRondas, asignarByes, sortearRonda, resolverLazo, mejorQue, NOMBRES };
