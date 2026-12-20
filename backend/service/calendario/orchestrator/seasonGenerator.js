'use strict';
/**
 * Generador de temporada: sustituye a generarCalendario.js. Función PURA (sin BD): recibe documentos
 * ya cargados y devuelve partidos + estados. La persistencia vive en persistence/mongoAdapter.js.
 *
 * Orden (de mayor a menor prioridad; lo que va después se adapta a lo anterior):
 *   1. Parones FIFA, parón navideño 24-31 dic y reserva de ±72 h en torno a las finales continentales de mayo
 *      (bloqueos para TODAS las competiciones). Ligas <= 20 equipos: ventana propia (3ª sem. agosto .. 3ª sem. mayo).
 *   2. Fases de liga/grupos continentales (sorteo + jornadas + fechas)           -> partidos FIJOS
 *   3. Copas nacionales: ventanas de todas las rondas + 1ª ronda sorteada         -> partidos FIJOS
 *   4. Ligas nacionales: planificadas alrededor de todo lo anterior
 * Nada se calla: los errores por competición se acumulan y, en modo estricto, abortan al final.
 */
const { REGLAS, ventanaTemporada, ventanasFIFA, ventanasNavidad, ventanaLigaCorta, inicioDia, DIA, H } = require('../core/reglas');
const { LineaTemporal } = require('../core/teamTimeline');
const { GestorAplazamientos } = require('../scheduler/gestorAplazamientos');
const { planificarLiga } = require('../scheduler/ligaScheduler');
const { planificarVentanasCopa, programarPartidos, semanasDe } = require('../scheduler/copaScheduler');
const { programarCalendarioInternacional } = require('../scheduler/intlScheduler');
const { sortearSuizo } = require('../algorithms/swissDraw');
const { asignarJornadas } = require('../algorithms/asignarJornadas');
const { sortearGrupos, fixturesGrupos } = require('../algorithms/sorteoGrupos');
const { estructuraRondas } = require('../algorithms/copaBracket');
const { crearCopa, generarRonda } = require('./faseEngine');
const { hashString } = require('../core/prng');
const { aligerar } = require('../persistence/mapeo');
const F = require('../config/formatos');
const { especDe } = require('../config/supercopas');
const { crearSupercopa, ventanaSupercopas } = require('../scheduler/supercopaScheduler');

const anioTemporada = (f) => { const d = new Date(f); return d.getMonth() >= 6 ? d.getFullYear() : d.getFullYear() - 1; };
const rangosSemanas = (ventana, idxs) => { const l = semanasDe(ventana); return idxs.filter(i => l[i] !== undefined).map(i => ({ desde: new Date(l[i]), hasta: new Date(l[i] + 6 * DIA + 23 * H) })); };

function auditarTimeline(tl, ventana, ventanasLiga = new Map(), ventanasPropias = new Map()) {
    const r = { violaciones72NoMarcadas: 0, violaciones72Marcadas: 0, enFIFA: 0, enNavidad: 0, enFinalesIntl: 0, fueraDeVentana: 0, fueraDeVentanaLiga: 0, partidos: tl.partidos.size };
    for (const arr of tl.eventos.values()) for (let i = 1; i < arr.length; i++) if (arr[i].t - arr[i - 1].t < 72 * H) {
        const p = tl.partidos.get(arr[i].id), q = tl.partidos.get(arr[i - 1].id);
        const marcado = [p, q].some(x => x.descansoReducido || x.estado === 'conflicto_sin_resolver') || (p.fijo && q.fijo);
        marcado ? r.violaciones72Marcadas++ : r.violaciones72NoMarcadas++;
    }
    for (const p of tl.partidos.values()) {
        const t = +p.fecha, bl = tl.bloqueos.find(b => t >= +b.desde && t <= +b.hasta);
        if (bl && p.estado !== 'conflicto_sin_resolver') { if (bl.tipo === 'NAVIDAD') r.enNavidad++; else if (bl.tipo === 'FINAL_INTL') r.enFinalesIntl++; else r.enFIFA++; }
        const vp = ventanasPropias.get(String(p.competicionId)) || ventana;
        if (+p.fecha < +vp.inicio || +p.fecha > +vp.fin) r.fueraDeVentana++;
        const vl = ventanasLiga.get(String(p.competicionId));
        if (vl && (t < +vl.inicio || t > +vl.fin)) r.fueraDeVentanaLiga++;
    }
    return r;
}

/**
 * Reserva de las finales continentales (equipos aún desconocidos): bloquea (final - 72 h, final + 72 h) para que
 * ningún partido de liga/copa/aplazado se acerque a < 72 h de la final. Una por instante distinto.
 */
function bloqueosFinalesIntl(anioInicio, horas = REGLAS.reservaFinalHoras) {
    const porInstante = new Map();
    for (const fmt of Object.keys(F.FINALES_INTL)) {
        const t = +F.fechaFinalDe(fmt, anioInicio);
        porInstante.set(t, [...(porInstante.get(t) || []), fmt]);
    }
    return [...porInstante].map(([t, formatos]) => ({ tipo: 'FINAL_INTL', formatos, final: new Date(t),
        desde: new Date(t - horas * H + 1), hasta: new Date(t + horas * H - 1) }));   // 72 h exactas siguen siendo válidas
}

/**
 * @param {object} a
 * @param {string} a.partidaId
 * @param {Date}   a.fechaActual            (Partida.fechaActual)
 * @param {Array}  a.competiciones          [{ _id, nombre, tipo, pais, clubes:[id], config? }]
 * @param {Array}  a.clubes                 [{ _id, pais, federacion, reputacion, division, esFilial }]
 * @param {object} [a.ligasJson]            contenido de ligas.json (opcional)
 * @param {object} [a.campeonesVigentes]    { ucl: clubId, ... } -> forzado al bombo 1
 */
function generarTemporada({ partidaId, fechaActual, competiciones, clubes, ligasJson = null, semilla = 1, campeonesVigentes = {}, opciones = {} }) {
    const opt = { intentosLiga: { completa: 8, ligera: 3 }, iteracionesJornadas: 120000, excluirFilialesCopa: true, estricto: true, ...opciones };
    const anio = anioTemporada(fechaActual), ventana = ventanaTemporada(anio);
    const tl = new LineaTemporal();
    const bloqueosNavidad = ventanasNavidad(anio), bloqueosFinales = bloqueosFinalesIntl(anio);
    [...ventanasFIFA(anio), ...bloqueosNavidad, ...bloqueosFinales].forEach(b => tl.agregarBloqueo(b));
    const ventanasLiga = new Map(), limitesLiga = new Map();      // ligas con ventana propia: id -> ventana / fin (ms)
    const ventanasPropias = new Map();  
    const gestor = new GestorAplazamientos(tl, { ventanaFin: ventana.fin, maxPorSlot: 12, limitePorCompeticion: limitesLiga });
    const ligasIdx = F.indexarLigas(ligasJson);
    const clubPorId = new Map(clubes.map(c => [String(c._id), c]));
    const informe = { anio, ventana, competiciones: {}, errores: [], advertencias: [], omitidas: [],
        finalesIntl: Object.fromEntries(Object.keys(F.FINALES_INTL).map(k => [k, F.fechaFinalDe(k, anio)])) };
    const estados = {};
    const s = (clave) => hashString(`${semilla}:${clave}`);
    const id = (c) => String(c._id);
    const intentar = (c, fn) => { try { fn(); } catch (e) { informe.errores.push({ competicion: c.nombre, id: id(c), codigo: e.code || 'ERROR', mensaje: e.message }); } };

    // Clasificar
    const grupos = { liga: [], copa: [], suizo: [], grupos: [], supercopa: [] };
    for (const c of competiciones) {
        if (c.tipo === 'supercopa') { c._formato = 'supercopa'; grupos.supercopa.push(c); continue; } 
        let fmt;
        try { fmt = F.detectarFormato(c); } catch (e) { informe.errores.push({ competicion: c.nombre, id: id(c), codigo: e.code, mensaje: e.message }); continue; }
        c._formato = fmt;
        if (fmt === 'liga') grupos.liga.push(c);
        else if (fmt === 'copa') grupos.copa.push(c);
        else if (F.FORMATOS_INTL[fmt]) (F.FORMATOS_INTL[fmt].tipo === 'suizo' ? grupos.suizo : grupos.grupos).push(c);
        else informe.omitidas.push({ competicion: c.nombre, id: id(c), motivo: `formato "${fmt}" aún no soportado por el generador` });
    }
    const participantes = (c, extra = {}) => (c.clubes || []).map(x => clubPorId.get(String(x))).filter(Boolean)
        .map(cl => ({ id: String(cl._id), pais: cl.federacion || cl.pais, fuerza: cl.reputacion || 0, ...extra }));

    const lunesDe = (ms) => inicioDia(ms) - ((new Date(ms).getUTCDay() + 6) % 7) * DIA;
    const rangosFinales = bloqueosFinales.map(b => { const l = lunesDe(+b.final); return { desde: new Date(l), hasta: new Date(l + 6 * DIA + 23 * H) }; });
    const koEvitar = [...rangosSemanas(ventana, F.SEMANAS_KO_INTL), ...rangosFinales];   // sin intersemanales de liga ni rondas de copa en semanas de finales
    const semanasContinentales = [...new Set(Object.values(F.FORMATOS_INTL).flatMap(f => f.semanas))];
    // las copas no comparten semana con Europa/Sudamérica. El parón navideño NO se añade aquí:
    // copaScheduler ya excluye las franjas bloqueadas (slotsSemana -> tl.enBloqueo).
    const rangosContinentales = rangosSemanas(ventana, semanasContinentales);
    const evitarCopas = [...koEvitar, ...rangosContinentales];

    // ---- 2. Continentales: fase de liga / grupos ----
    for (const c of [...grupos.suizo, ...grupos.grupos]) intentar(c, () => {
        const fmt = F.FORMATOS_INTL[c._formato], eq = participantes(c);
        let ms, estado;
        if (fmt.tipo === 'suizo') {
            const sorteo = sortearSuizo(eq, { numBombos: fmt.numBombos, rivalesPorBombo: fmt.rivalesPorBombo, maxMismoPais: fmt.maxMismoPais,
                semilla: s(id(c) + ':sorteo'), forzadosBombo1: campeonesVigentes[c._formato] ? [String(campeonesVigentes[c._formato])] : [] });
            const asig = asignarJornadas(sorteo.partidos, fmt.jornadas, { semilla: s(id(c) + ':jornadas'), iteraciones: opt.iteracionesJornadas });
            ms = asig.partidos.map(p => ({ id: `${id(c)}:J${p.jornada}:${p.local}:${p.visitante}`, competicionId: id(c), tipo: 'LIGA', fase: 'liga', jornada: p.jornada, local: p.local, visitante: p.visitante, fijo: true }));
            estado = { tipo: 'suizo', formato: c._formato, fase: 'liga', bombos: sorteo.bombos, jornadas: fmt.jornadas, eliminatoriasPendientes: true };
        } else {
            const gr = sortearGrupos(eq, { numGrupos: fmt.numGrupos, tamGrupo: fmt.tamGrupo, maxMismoPais: fmt.maxMismoPais, semilla: s(id(c) + ':sorteo') });
            ms = fixturesGrupos(gr, { semilla: s(id(c) + ':fixtures') }).map(p => ({ id: `${id(c)}:G${p.grupo}:J${p.jornada}:${p.local}:${p.visitante}`, competicionId: id(c), tipo: 'LIGA', fase: 'grupos', grupo: p.grupo, jornada: p.jornada, local: p.local, visitante: p.visitante, fijo: true }));
            estado = { tipo: 'grupos', formato: c._formato, fase: 'grupos', grupos: gr, jornadas: fmt.jornadas, eliminatoriasPendientes: true };
        }
        estado.fechaFinal = F.fechaFinalDe(c._formato, anio);   // fecha exacta de la final (la eliminatoria debe usarla)
        const rep = new Map(eq.map(e => [e.id, e.fuerza]));
        programarCalendarioInternacional(ms, fmt, { tl, gestor, ventana, semilla: s(id(c) + ':fechas'), prioridad: p => rep.get(p.local) + rep.get(p.visitante) });
        estados[id(c)] = estado;
        informe.competiciones[id(c)] = { nombre: c.nombre, formato: c._formato, partidos: ms.length, fechaFinal: estado.fechaFinal };
    });

    // ---- 2b. Supercopas
    const ventanaSuper = ventanaSupercopas(anio, ventana);
    const superRangos = new Map();                                 // pais -> semanas ocupadas (sin intersemanales de liga)
    const supers = grupos.supercopa.map(c => ({ c, ...especDe(c) }))
        .sort((a, b) => a.spec.prioridad - b.spec.prioridad || id(a.c).localeCompare(id(b.c)));
    for (const { c, spec, advertencia } of supers) intentar(c, () => {
        if (advertencia) informe.advertencias.push(advertencia);
        const eq = participantes(c).map(e => ({ id: e.id, fuerza: e.fuerza }));
        if (eq.length < 2) { informe.omitidas.push({ competicion: c.nombre, id: id(c), motivo: 'supercopa sin participantes (¿campeones aún sin definir?)' }); return; }
        const { ko, formato, fechas } = crearSupercopa({ id: id(c), nombre: c.nombre, pais: c.pais, eq, spec, anio, tl, ventana: ventanaSuper, semilla: s(id(c)) });
        ventanasPropias.set(id(c), ventanaSuper);
        generarRonda(ko, { programar: (ps, r, leg, vl) => programarPartidos(ps, vl, { tl, gestor, ventana: ventanaSuper, semilla: s(`${id(c)}:${r.clave}:${leg}`) }) });
        estados[id(c)] = { tipo: 'supercopa', formato: `supercopa_${formato}`, ambito: spec.ambito, fase: 'eliminatorias', ko: aligerar(ko) };
        const semanas = [...(fechas.semis || []), fechas.final].map(t => { const l = lunesDe(t); return { desde: new Date(l), hasta: new Date(l + 6 * DIA + 23 * H) }; });
        //evitarCopas.push(...semanas);                              // las copas no usan esas semanas (planificarVentanasCopa las recibe después)
        const rango = (t) => { const l = lunesDe(t); return { desde: new Date(l), hasta: new Date(l + 6 * DIA + 23 * H) }; };
        if (formato === 'semis_final') evitarCopas.push(rango(fechas.final));        // la final aún no está en la línea temporal
        if (spec.ambito !== 'internacional')
            superRangos.set(c.pais, [...(superRangos.get(c.pais) || []), ...[...(fechas.semis || []), fechas.final].map(rango)]);
    });

    // ---- 3. Copas nacionales: ventanas + 1ª ronda ----
    const cupRangos = new Map();
    for (const c of grupos.copa) intentar(c, () => {
        const eq = (c.clubes || []).map(x => clubPorId.get(String(x))).filter(cl => cl && !(opt.excluirFilialesCopa && cl.esFilial))
            .map(cl => ({ id: String(cl._id), fuerza: cl.reputacion || 0, division: cl.division || 1 }));
        if (eq.length < 2) { informe.omitidas.push({ competicion: c.nombre, id: id(c), motivo: 'menos de 2 equipos' }); return; }
        const spec = F.specCopaDe(c), { rondas } = estructuraRondas(eq.length, spec);
        const vent = planificarVentanasCopa(rondas, { ventana, tl, evitar: evitarCopas });
        cupRangos.set(c.pais, [...(cupRangos.get(c.pais) || []), ...vent.rangos]);
        const estado = crearCopa({ id: id(c), nombre: c.nombre, pais: c.pais, spec, equipos: eq, semilla: s(id(c)), ventanas: vent.porClave });
        const fz = (x) => estado.equipos[x].fuerza;
        generarRonda(estado, { programar: (ps, r, leg, vl) => programarPartidos(ps, vl, { tl, gestor, ventana, semilla: s(`${id(c)}:${r.clave}:${leg}`), prioridad: p => fz(p.local) + fz(p.visitante) }) });
        estados[id(c)] = aligerar(estado);
        informe.competiciones[id(c)] = { nombre: c.nombre, formato: 'copa', equipos: eq.length, rondas: rondas.length, primeraRonda: Object.keys(estado.partidos).length };
    });

    // ---- 4. Ligas nacionales ----
    for (const c of grupos.liga) intentar(c, () => {
        const eq = participantes(c).map(e => ({ id: e.id, reputacion: e.fuerza }));
        if (eq.length < 2) { informe.omitidas.push({ competicion: c.nombre, id: id(c), motivo: 'menos de 2 equipos' }); return; }
        const sim = F.simulacionDe(c, ligasIdx), vueltas = F.vueltasDe(c, ligasIdx);
        const corta = eq.length <= REGLAS.ligaCorta.maxEquipos;             // <= 20 equipos: ventana propia y fin obligatorio
        const ventanaLiga = corta ? ventanaLigaCorta(anio) : ventana;
        if (corta) { ventanasLiga.set(id(c), ventanaLiga); limitesLiga.set(id(c), +ventanaLiga.fin); }
        const plan = planificarLiga({ equipos: eq, anioInicio: anio, ventana: ventanaLiga, timeline: tl, vueltas, semilla: s(id(c)), idPrefijo: id(c), competicionId: id(c),
            // intersemanal (mar-jue) solo en semanas sin copa de su país ni jornadas/eliminatorias/finales continentales (de CUALQUIER competición)
            semanasSinMid: [...(cupRangos.get(c.pais) || []), ...(superRangos.get(c.pais) || []), ...koEvitar, ...rangosContinentales], intentos: opt.intentosLiga[sim] || 3 });
        const inf = plan.informe;
        if (vueltas === 'auto' && inf.vueltas === 1) informe.advertencias.push(`${c.nombre}: no cabe la doble vuelta en la ventana; se juega a vuelta única (${inf.jornadas} jornadas).`);
        if (inf.sinResolver || inf.reducidos) informe.advertencias.push(`${c.nombre}: ${inf.reducidos} partidos con descanso reducido, ${inf.sinResolver} sin resolver.`);
        informe.competiciones[id(c)] = { nombre: c.nombre, formato: 'liga', equipos: eq.length, vueltas: inf.vueltas, jornadas: inf.jornadas, intersemanales: inf.mid, semanasLibres: inf.semanasLibres, reducidos: inf.reducidos, sinResolver: inf.sinResolver, ventana: { inicio: ventanaLiga.inicio, fin: ventanaLiga.fin } };
    });

    informe.auditoria = auditarTimeline(tl, ventana, ventanasLiga, ventanasPropias);
    const au = informe.auditoria;
    if (au.violaciones72NoMarcadas || au.enFIFA || au.enNavidad || au.enFinalesIntl || au.fueraDeVentana || au.fueraDeVentanaLiga)
        informe.errores.push({ competicion: '*', codigo: 'AUDITORIA_FALLIDA', mensaje: JSON.stringify(informe.auditoria) });
    if (opt.estricto && informe.errores.length) throw Object.assign(new Error(`generarTemporada: ${informe.errores.length} error(es): ${informe.errores.map(e => `${e.competicion}[${e.codigo}]`).join(', ')}`), { code: 'TEMPORADA_INCOMPLETA', informe });

    return { partidos: [...tl.partidos.values()], estados, informe, timeline: tl, limitesLiga };
}

module.exports = { generarTemporada, anioTemporada, auditarTimeline };