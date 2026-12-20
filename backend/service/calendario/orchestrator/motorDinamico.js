'use strict';
/**
 * Motor dinámico: sustituye a motorCompeticiones.js. Se llama tras simular cada día (o cada jornada).
 * Para cada competición con fases pendientes, comprueba si puede avanzar y, si puede:
 *   copas            -> cierra la ronda (resultados leídos de los partidos) y sortea + programa la siguiente
 *   fase de liga/grupos continental terminada -> clasificación -> cuadro fijo -> primera ronda
 *   eliminatorias continentales -> cierra ronda y programa la siguiente
 * Los partidos nuevos se programan como FIJOS sobre la línea temporal real; los partidos de liga que chocan se
 * aplazan con la cola de aplazamientos (nada se mueve en silencio: cada cambio sale en `cambios`).
 *
 * Idempotente: llamarlo dos veces seguidas no duplica nada (ids deterministas + estado persistido).
 * `store` es una interfaz mínima (ver persistence/memoryStore.js y mongoStore.js).
 */
const { ventanaTemporada, ventanasFIFA, DIA } = require('../core/reglas');
const { LineaTemporal } = require('../core/teamTimeline');
const { GestorAplazamientos } = require('../scheduler/gestorAplazamientos');
const { programarPartidos, semanasDe } = require('../scheduler/copaScheduler');
const { crearEliminatoria, avanzar, rondaCompleta } = require('./faseEngine');
const { clasificacionUnica, clasificacionGrupos, ordenarGlobal } = require('../algorithms/clasificacion');
const { cuadroSuizo, cuadroLibertadores, cuadroSudamericana } = require('../algorithms/cuadroKO');
const { aPartidoDoc, partidoDocAMotor, aligerar, hidratar } = require('../persistence/mapeo');
const { hashString } = require('../core/prng');
const F = require('../config/formatos');

const err = (code, msg) => Object.assign(new Error(msg), { code });
const esContinental = (c) => c.estadoFases && (c.estadoFases.tipo === 'suizo' || c.estadoFases.tipo === 'grupos');
const pendiente = (c) => c.estadoFases && !c.estadoFases.campeon && c.estadoFases.fase !== 'finalizada' && (c.tipo === 'copa' || c.tipo === 'supercopa' || esContinental(c));

async function avanzarCompeticiones({ store, fecha, anio, semilla = 1, autoPenaltis = false, alCoronar = null }) {
    const ventana = ventanaTemporada(anio);
    const comps = await store.competiciones(), clubes = await store.clubes();
    const rep = new Map(clubes.map(c => [String(c._id), c.reputacion || 0]));
    const semillaTabla = (cid) => hashString(`${semilla}:${cid}:tabla`);
    const informe = { procesadas: [], partidosNuevos: 0, aplazados: 0, sinHueco: [], conflictosFijos: [], campeones: {} };
    const cambios = { nuevos: [], actualizados: new Map(), estados: {}, campeones: {} };

    // ---- Fase 1: ¿qué competiciones pueden avanzar? (sin tocar la línea temporal) ----
    const trabajos = [];
    for (const c of comps.filter(pendiente)) {
        const cid = String(c._id), docs = await store.partidosDeCompeticion(cid);
        if (c.tipo === 'copa') {
            const estado = hidratar(c.estadoFases, docs), r = estado.rondas[estado.rondaIdx];
            if (!estado.campeon && (!r.generada || rondaCompleta(estado))) trabajos.push({ tipo: 'copa', c, cid, docs, estado });
            continue;
        }
        const est = JSON.parse(JSON.stringify(c.estadoFases));
        if (est.fase === 'liga' || est.fase === 'grupos') {
            if (!docs.filter(d => d.fase === est.fase).every(d => d.jugado)) continue;
            let terceros = null;
            const dep = F.FORMATOS_INTL[est.formato].terceros;
            if (dep) {
                const lib = comps.find(x => x.estadoFases && x.estadoFases.formato === dep);
                if (!lib) throw err('DEPENDENCIA_AUSENTE', `${c.nombre}: falta la competición ${dep}`);
                const libDocs = await store.partidosDeCompeticion(String(lib._id));
                if (!libDocs.filter(d => d.fase === 'grupos').every(d => d.jugado)) continue;         // aún no se conocen los terceros
                const tabs = clasificacionGrupos(libDocs.filter(d => d.fase === 'grupos').map(partidoDocAMotor), lib.estadoFases.grupos, semillaTabla(String(lib._id)));
                terceros = ordenarGlobal(Object.keys(tabs).sort().map(g => tabs[g][2]), semillaTabla(String(lib._id))).map(s => s.id);
            }
            trabajos.push({ tipo: 'continental-crear', c, cid, docs, est, terceros });
        } else if (est.fase === 'eliminatorias') {
            const claves = new Set(est.ko.rondas.map(r => r.clave));
            const ko = hidratar(est.ko, docs.filter(d => claves.has(d.fase))), r = ko.rondas[ko.rondaIdx];
            if (!ko.campeon && (!r.generada || rondaCompleta(ko))) trabajos.push({ tipo: 'continental-avanzar', c, cid, docs, est, ko, claves });
        }
    }
    if (!trabajos.length) return { informe, cambios, aplicados: false };

    // ---- Fase 2: línea temporal real y programación ----
    const tipoComp = new Map(comps.map(c => [String(c._id), c.tipo]));
    const docsTl = await store.partidosDesde(new Date(+fecha - 6 * DIA));
    const tl = new LineaTemporal(); ventanasFIFA(anio).forEach(b => tl.agregarBloqueo(b));
    const ultimaLiga = new Map();
    for (const d of docsTl) {
        const m = partidoDocAMotor(d), esLiga = tipoComp.get(String(d.competicionId)) === 'liga';
        m.fijo = !!d.jugado || !esLiga;
        tl.agregar(m);
        if (esLiga) ultimaLiga.set(String(d.competicionId), Math.max(ultimaLiga.get(String(d.competicionId)) || 0, +d.fecha));
    }
    const gestor = new GestorAplazamientos(tl, { ventanaFin: ventana.fin, maxPorSlot: 12 });
    const limiteDe = (p) => Math.min(+ventana.fin, Math.max((ultimaLiga.get(String(p.competicionId)) || +ventana.fin) - 3 * DIA, +p.fecha + 14 * DIA));
    const tocados = new Set();
    const fz = (id) => rep.get(String(id)) || 0;
    const programarDe = (cid) => (ps, r, leg, vl) => {
        const inf = programarPartidos(ps, vl, { tl, gestor, ventana, semilla: hashString(`${semilla}:${cid}:${r.clave}:${leg}`), prioridad: p => fz(p.local) + fz(p.visitante), limiteDe });
        [...(inf.movidosIds || []), ...inf.sinHueco].forEach(id => tocados.add(id));
        informe.aplazados += inf.movidos; informe.sinHueco.push(...inf.sinHueco); informe.conflictosFijos.push(...inf.conflictosFijos);
        return inf;
    };
    const volcar = (estado, docs) => {                      // diferencias entre el estado del motor y lo guardado
        const porClave = new Map(docs.map(d => [d.clave, d]));
        for (const p of Object.values(estado.partidos)) {
            const d = porClave.get(p.id);
            if (!d) { cambios.nuevos.push(aPartidoDoc(p, d ? d.partidaId : store.partidaId)); informe.partidosNuevos++; }
            else if (String(d.ganadorPenaltis || '') !== String(p.ganadorPenaltis || '') || !!d.penaltisSimulados !== !!p.penaltisSimulados)
                cambios.actualizados.set(p.id, { ganadorPenaltis: p.ganadorPenaltis || null, penaltisSimulados: !!p.penaltisSimulados });
        }
    };

    for (const t of trabajos) {
        const prog = programarDe(t.cid);
        if (t.tipo === 'copa') {
            const a = avanzar(t.estado, { programar: prog, autoPenaltis });
            volcar(t.estado, t.docs);
            cambios.estados[t.cid] = aligerar(t.estado);
            if (t.estado.campeon) { cambios.campeones[t.cid] = t.estado.campeon; informe.campeones[t.cid] = t.estado.campeon; }
            informe.procesadas.push({ competicion: t.c.nombre, accion: a.accion });
            continue;
        }
        const fmt = F.FORMATOS_INTL[t.est.formato];
        let { est, ko, claves } = t, docsKO = t.docs;
        if (t.tipo === 'continental-crear') {
            const ms = t.docs.filter(d => d.fase === est.fase).map(partidoDocAMotor);
            let cuadro, equipos;
            if (est.tipo === 'suizo') {
                const ids = est.bombos.flat(), tabla = clasificacionUnica(ms, ids, semillaTabla(t.cid));
                cuadro = cuadroSuizo(tabla.map(x => x.id), { semilla: hashString(`${semilla}:${t.cid}`) }); equipos = ids;
            } else {
                const tabs = clasificacionGrupos(ms, est.grupos, semillaTabla(t.cid));
                cuadro = est.formato === 'sudamericana' ? cuadroSudamericana(tabs, t.terceros, { semilla: hashString(`${semilla}:${t.cid}`) })
                    : cuadroLibertadores(tabs, { semilla: hashString(`${semilla}:${t.cid}`) });
                equipos = [...est.grupos.flatMap(g => g.equipos), ...(t.terceros || [])];
            }
            const lunes = semanasDe(ventana);
            const rondas = cuadro.rondas.map(r => {
                const cfg = fmt.ko.find(k => k.clave === r.clave);
                if (!cfg) throw err('KO_SIN_VENTANA', `${t.c.nombre}: la ronda ${r.clave} no tiene semanas definidas`);
                return { ...r, ventana: cfg.semanas.map(w => ({ lunes: lunes[w], dia: r.esFinal ? 'final' : 'mid', plantilla: r.esFinal ? null : fmt.plantilla })) };
            });
            ko = crearEliminatoria({ id: `${t.cid}:KO`, competicionId: t.cid, nombre: t.c.nombre, rondas, equipos: [...new Set(equipos)].map(id => ({ id, fuerza: fz(id) })),
                ranking: cuadro.ranking, semilla: hashString(`${semilla}:${t.cid}:ko`), jornadaBase: fmt.jornadas });
            claves = new Set(rondas.map(r => r.clave)); docsKO = [];
            est.fase = 'eliminatorias';
        }
        const a = avanzar(ko, { programar: prog, autoPenaltis });
        volcar(ko, docsKO);
        est.ko = aligerar(ko);
        if (ko.campeon) { est.campeon = ko.campeon; est.fase = 'finalizada'; cambios.campeones[t.cid] = ko.campeon; informe.campeones[t.cid] = ko.campeon; }
        cambios.estados[t.cid] = est;
        informe.procesadas.push({ competicion: t.c.nombre, accion: a.accion });
    }

    const nuevosIds = new Set(cambios.nuevos.map(d => d.clave));
    for (const id of tocados) {
        const p = tl.partidos.get(id);
        if (!p || nuevosIds.has(id)) continue;
        cambios.actualizados.set(id, { ...(cambios.actualizados.get(id) || {}), fecha: p.fecha, estado: p.estado || 'programado', fechaOriginal: p.fechaOriginal || null,
            motivoAplazamiento: p.motivoAplazamiento || null, descansoReducido: !!p.descansoReducido });
    }
    await store.aplicar(cambios);
    // Solo tras guardar: una competición con campeón ya no vuelve a procesarse, así que se avisa una vez
    if (alCoronar) {
        for (const [cid, clubId] of Object.entries(informe.campeones)) {
            try { await alCoronar(comps.find(c => String(c._id) === cid), clubId); }
            catch (e) { console.error(`Error al premiar al campeón de ${cid}:`, e); }
        }
    }
    return { informe, cambios, aplicados: true };
}

module.exports = { avanzarCompeticiones };