'use strict';
/**
 * FASE 2 · Misiones de ojeo y cantera (orquestación en BD). La lógica de decisión es pura y vive en:
 *   service/ojeoCriterios.js (nivel, bonus, puntuación, selección)  y  service/generadorCamadas.js (fábricas de jugadores).
 *
 * procesarDiaOjeo() se llama una vez por cada día simulado y hace, en este orden:
 *   1. resolverMisiones      ojeador / jefeOjeadores cuya fechaRegreso ya llegó → estado 'libre' + InformeOjeo.
 *                            · ojeador de un club MATRIZ  → jugadores de primer equipo (ojeoAdulto).
 *                            · ojeador de un FILIAL (club.esFilial) → promesas 15-17 (ojeoCantera); el informe se archiva en la matriz.
 *   2. informesMensuales     día 1 de cada mes: informe de "oportunidades de mercado" del jefeOjeadores (club del usuario).
 *   3. entrenadoresFilial    cada semana: el entrenadorPrincipal del FILIAL da XP extra y profesionalidad a los sub-20 del filial y de su matriz.
 *   4. convocatoriasMatriz   cada semana, solo si el usuario dirige un FILIAL: su matriz (IA) convoca 1 partido o asciende jugadores.
 *
 * Idempotencia: una misión se "reclama" con un updateOne atómico (enMision → libre) antes de generar nada; el informe mensual
 * tiene índice único (club, mes); la semana de cantera se reclama en Partida.ojeo.ultimaSemanaCantera.
 * Si algo falla tras reclamar una misión, se compensa (se borran los jugadores creados y el ojeador vuelve a 'enMision').
 *
 * models = { Jugador, Empleado, Club, Partida, InformeOjeo }
 */
const mongoose = require('mongoose');
const { crearRng, clamp } = require('../lib/rngSemillaJugEmp');
const B = require('../config/balance');
const eco = require('../generador/economia');
const { asignarDorsal } = require('./alineacion');
const camadas = require('./generadorCamadas');
const { edadA } = require('./retirosYReconversion');
const C = require('./ojeoCriterios');

const M = B.MISIONES;
const sid = (x) => String(x);
const num = (x, d = 0) => (typeof x === 'number' && !Number.isNaN(x) ? x : d);
const idNativo = (id) => { const s = sid(id); return /^[0-9a-f]{24}$/i.test(s) ? new mongoose.Types.ObjectId(s) : id; };
const acertados = (r) => (r ? (r.matchedCount != null ? r.matchedCount : r.n != null ? r.n : 0) : 0);

// ---------- Entorno de una pasada ----------
function crearEntorno({ models, partidaId, fecha, clubUsuarioId, opciones }) {
  const f = new Date(fecha);
  const { Jugador, Empleado, Club, Partida, InformeOjeo } = models;
  const E = {
    models, partidaId, f, clubUsuarioId, pidNativo: idNativo(partidaId), col: Partida.collection,
    rng: crearRng(opciones.semilla != null ? opciones.semilla : `ojeo:${partidaId}:${C.claveDia(f)}`),
    resumen: { fecha: f, misiones: [], informesMensuales: [], cantera: null, buzon: [], errores: [] },
    _nombres: null, _ocupados: new Map()
  };

  /** ctx.nombresUsados: nombres de Jugador + Empleado de la partida, cargados una sola vez por pasada (y compartidos entre misiones). */
  E.nombres = async () => {
    if (!E._nombres) {
      const [a, b] = await Promise.all([Jugador.distinct('nombre', { partidaId }), Empleado.distinct('nombre', { partidaId })]);
      E._nombres = new Set([...a, ...b]);
    }
    return E._nombres;
  };

  /** Reserva 1 hueco del tope anual de jugadores generados por ojeo (MAX_GENERADOS_OJEO_TEMPORADA). Contador en Partida.ojeo. */
  E.reservarCupo = async () => {
    const anioT = C.anioTemporada(f);
    await E.col.updateOne({ _id: E.pidNativo, 'ojeo.anioTemporada': { $ne: anioT } }, { $set: { 'ojeo.anioTemporada': anioT, 'ojeo.generados': 0 } });
    const r = await E.col.updateOne({ _id: E.pidNativo, 'ojeo.anioTemporada': anioT, 'ojeo.generados': { $lt: B.REGENS.OJEO.MAX_GENERADOS_OJEO_TEMPORADA } }, { $inc: { 'ojeo.generados': 1 } });
    return acertados(r) === 1;
  };

  /** Dorsales ocupados de un club (filial o matriz). */
  E.ocupados = async (clubId) => {
    const k = sid(clubId);
    if (!E._ocupados.has(k)) E._ocupados.set(k, new Set((await Jugador.find({ partidaId, clubActual: clubId }).select('dorsal').lean()).map((j) => j.dorsal).filter(Boolean)));
    return E._ocupados.get(k);
  };

  /** Perfil del club (nivel, huecos, presupuesto), sus propios ids (club + filiales) y lo que ya figura en su radar. */
  E.contextoClub = async (club) => {
    const jugadores = await Jugador.find({ partidaId, clubActual: club._id, estadoClub: { $in: ['primerEquipo', 'cedido'] } }).select('posicionPrincipal valoracion').lean();
    const filiales = await Club.find({ partidaId, clubMatriz: club._id }).select('_id').lean();
    const previos = await InformeOjeo.find({ partidaId, clubId: club._id, archivado: { $ne: true } }).select('hallazgos.jugador').lean();
    const excluidos = [...new Set([...previos.flatMap((i) => (i.hallazgos || []).map((h) => sid(h.jugador))), ...(club.listaObjetivos || []).map(sid)])];
    return { perfil: C.perfilClub(jugadores, club, f), propios: [club._id, ...filiales.map((c) => c._id)], excluidos };
  };
  return E;
}

const hallazgoDe = (j, tipo, p, extra = {}) => ({
  jugador: j._id, tipo, afinidad: Math.round(p.score), motivos: p.motivos,
  clubId: j.clubActual || null, valoracion: num(j.valoracion), potencial: num(j.potencial), ...extra
});

// ---------- Fichar a prueba un juvenil descubierto en la cantera del club ----------
async function fichaACantera(E, ctx, j, club, filial) {
  const repClub = num(club.reputacion);
  const anios = eco.aniosContratoJugador(ctx.rng, { edad: j.edad, esFilial: true, ca: j.valoracion, repClub });
  j.salario = eco.salarioJugador({ ca: j.valoracion, pa: j.potencial, edad: j.edad, repClub, ambicion: j.ambicion != null ? j.ambicion : 50, esFilial: true, pais: club.pais });
  j.finContrato = eco.finContrato(E.f, anios);
  j.fechaFinContratoOriginal = j.finContrato;
  j.clubActual = filial._id;
  j.estadoClub = 'cantera';
  j.agenteLibreDesde = null;
  j.fechaUltimoFichaje = E.f;
  j.mercado = { ...(j.mercado || {}), transferible: false };
  const ocupados = await E.ocupados(filial._id);
  j.dorsal = asignarDorsal(ctx.rng, j.posicionPrincipal, 'suplente', ocupados);
  ocupados.add(j.dorsal);
}

// ---------- Ojeo de primer equipo (ojeador / jefeOjeadores) ----------
async function ojeoAdulto(E, ctx, emp, club, pais, nivel, criterio, bonus, creados) {
  const { Jugador, Club } = E.models;
  const rng = ctx.rng;
  const cc = await E.contextoClub(club);
  const nHall = C.numeroInforme(rng, M.INFORME_ADULTO, bonus);
  const pGen = camadas.probabilidadHallazgoOjeo('ojeador', nivel);   // por hallazgo: 8-15 % son agentes libres nuevos

  let nGen = 0, cupoAgotado = false;
  for (let i = 0; i < nHall; i++) if (rng.chance(pGen)) { if (await E.reservarCupo()) nGen++; else cupoAgotado = true; }

  // Existentes: jugadores de clubes de ese país que el ojeador logra ver, elegidos según su criterio
  const clubes = await Club.find({ partidaId: E.partidaId, pais, esFilial: { $ne: true }, _id: { $nin: cc.propios } }).select('_id reputacion').lean();
  const rep = new Map(clubes.map((c) => [sid(c._id), num(c.reputacion)]));
  const js = clubes.length ? await Jugador.find({
    partidaId: E.partidaId, clubActual: { $in: clubes.map((c) => c._id) }, estadoClub: { $in: ['primerEquipo', 'cedido'] }, _id: { $nin: cc.excluidos }
  }).select('nombre edad posicionPrincipal valoracion potencial valorMercado finContrato clubActual mercado').lean() : [];
  const candidatos = js.filter((j) => num(j.edad) >= M.EDAD_ADULTO_MIN).map((j) => {
    const p = C.puntuarCandidato(j, cc.perfil);
    return { j, score: p.score, motivos: p.motivos, vis: C.visibilidad(j, rep.get(sid(j.clubActual)), nivel) };
  });
  const elegidos = C.seleccionar(rng, candidatos, nHall - nGen, criterio);

  // Nuevos: agentes libres formados (19-30) generados con las mismas fábricas del juego
  const nuevos = [];
  for (let i = 0; i < nGen; i++) { const j = camadas.generarJugadorOjeado(ctx, pais, nivel); j.partidaId = E.partidaId; nuevos.push(j); }
  const docs = nuevos.length ? await Jugador.insertMany(nuevos) : [];
  docs.forEach((d) => creados.jugadores.push(d._id));

  const hallazgos = [
    ...elegidos.map((c) => hallazgoDe(c.j, 'existente', c)),
    ...docs.map((d) => hallazgoDe(d, 'libreNuevo', C.puntuarCandidato(d, cc.perfil)))
  ].sort((a, b) => b.afinidad - a.afinidad);
  return { hallazgos, generados: docs.length, cupoAgotado };
}

// ---------- Ojeo de cantera (ojeador cuyo clubActual es un FILIAL) ----------
/** Prob. de que un hallazgo de cantera sea un juvenil generado: interpolada con el nivel del ojeador (REGENS.OJEO.PROB_JUVENIL_GENERADO). */
const probJuvenilGenerado = (nivel) => { const [a, b] = B.REGENS.OJEO.PROB_JUVENIL_GENERADO; return a + (b - a) * clamp(nivel / 100, 0, 1); };

/** @param club   club que recibe el informe y paga (la MATRIZ del filial; si no la tiene, el propio filial)
 *  @param filial club del empleado: los juveniles descubiertos se incorporan a su plantilla */
async function ojeoCantera(E, ctx, emp, club, filial, pais, nivel, criterio, bonus, creados) {
  const { Jugador, Club } = E.models;
  const rng = ctx.rng;
  const cc = await E.contextoClub(club);
  const nProm = C.numeroInforme(rng, M.INFORME_CANTERA, bonus);
  const pGen = probJuvenilGenerado(nivel);   // 70-80 % por promesa: juvenil nuevo

  let nGen = 0, cupoAgotado = false;
  for (let i = 0; i < nProm; i++) if (rng.chance(pGen)) { if (await E.reservarCupo()) nGen++; else cupoAgotado = true; }

  // Existentes: juveniles de las canteras de otros clubes de ese país
  const canteras = await Club.find({ partidaId: E.partidaId, pais, esFilial: true, _id: { $nin: cc.propios } }).select('_id reputacion').lean();
  const rep = new Map(canteras.map((c) => [sid(c._id), num(c.reputacion)]));
  const js = canteras.length ? await Jugador.find({
    partidaId: E.partidaId, clubActual: { $in: canteras.map((c) => c._id) }, estadoClub: 'cantera', _id: { $nin: cc.excluidos }
  }).select('nombre edad posicionPrincipal valoracion potencial clubActual').lean() : [];
  const candidatos = js.filter((j) => num(j.edad) >= M.EDAD_JUVENIL[0] && num(j.edad) <= M.EDAD_JUVENIL[1]).map((j) => {
    const p = C.puntuarPromesa(j);
    return { j, score: p.score, motivos: p.motivos, vis: C.visibilidad(j, rep.get(sid(j.clubActual)), nivel) };
  });
  const elegidos = C.seleccionar(rng, candidatos, nProm - nGen, criterio);

  // Nuevos: juveniles a prueba en la plantilla del filial del ojeador
  const nuevos = [];
  for (let i = 0; i < nGen; i++) {
    const j = camadas.generarJuvenilOjeado(ctx, pais, nivel);
    j.partidaId = E.partidaId;
    await fichaACantera(E, ctx, j, club, filial);
    nuevos.push(j);
  }
  const docs = nuevos.length ? await Jugador.insertMany(nuevos) : [];
  docs.forEach((d) => creados.jugadores.push(d._id));
  if (docs.length) {
    await Club.updateOne({ _id: filial._id }, { $push: { plantilla: { $each: docs.map((d) => d._id) } } });
    creados.filialId = filial._id;
  }

  const hallazgos = [
    ...elegidos.map((c) => hallazgoDe(c.j, 'juvenilExistente', c)),
    ...docs.map((d) => hallazgoDe(d, 'juvenilNuevo', C.puntuarPromesa(d), { incorporado: true }))
  ].sort((a, b) => b.afinidad - a.afinidad);
  return { hallazgos, generados: docs.length, cupoAgotado };
}

// ---------- 1. Resolución de misiones ----------
async function resolverMision(E, emp) {
  const { Empleado, Club, InformeOjeo, Jugador } = E.models;
  // Reclamo atómico: solo una pasada puede resolver esta misión
  const claim = await Empleado.updateOne(
    { _id: emp._id, estado: 'enMision', fechaRegreso: { $lte: E.f } },
    { $set: { estado: 'libre', paisDestino: null, fechaRegreso: null, fechaInicioMision: null } }
  );
  if (acertados(claim) !== 1) return null;

  const base = { empleadoId: emp._id, nombre: emp.nombre, tipo: emp.tipo, pais: emp.paisDestino };
  if (!M.TIPOS.includes(emp.tipo) || !emp.clubActual || !emp.paisDestino) return { ...base, informeId: null, sinInforme: true };
  const clubEmp = (await Club.find({ _id: emp.clubActual }).lean())[0];
  if (!clubEmp) return { ...base, informeId: null, sinInforme: true };
  // Ojeador de un filial: ojea promesas para el filial, pero el informe y la reputación/presupuesto son de la matriz (donde lo lee el usuario)
  const esFilial = clubEmp.esFilial === true;
  const matriz = esFilial && clubEmp.clubMatriz ? (await Club.find({ _id: clubEmp.clubMatriz }).lean())[0] : null;
  const club = matriz || clubEmp;

  const creados = { jugadores: [], filialId: null };
  try {
    const pais = emp.paisDestino;
    const meses = emp.fechaInicioMision ? C.mesesEntre(emp.fechaInicioMision, emp.fechaRegreso) : 0;
    const bonus = C.bonusMision(emp, pais);
    const nivel = C.nivelDeteccion(emp);
    const criterio = C.criterio(emp, bonus, meses);
    const ctx = { rng: E.rng.fork(`mision:${emp._id}:${C.claveDia(E.f)}`), fechaPartida: E.f, nombresUsados: await E.nombres() };

    const r = esFilial
      ? await ojeoCantera(E, ctx, emp, club, clubEmp, pais, nivel, criterio, bonus, creados)
      : await ojeoAdulto(E, ctx, emp, club, pais, nivel, criterio, bonus, creados);

    const informe = await InformeOjeo.create({
      partidaId: E.partidaId, clubId: club._id, tipo: 'mision', ojeadorTipo: emp.tipo, empleadoId: emp._id, empleadoNombre: emp.nombre,
      paisDestino: pais, fecha: E.f, fechaInicioMision: emp.fechaInicioMision || null, duracionMeses: meses || null,
      bonus, nivelDeteccion: Math.round(nivel), criterio: Math.round(criterio * 100), hallazgos: r.hallazgos
    });
    const resultado = { ...base, informeId: informe._id, clubId: club._id, desdeFilial: esFilial, hallazgos: r.hallazgos.length, generados: r.generados, cupoAgotado: r.cupoAgotado, bonus: bonus.total };
    if (E.clubUsuarioId && sid(club._id) === sid(E.clubUsuarioId)) {
      E.resumen.buzon.push({ tipo: 'informeOjeo', informeId: informe._id, clubId: club._id, titulo: `${emp.nombre} vuelve de ${pais} con ${r.hallazgos.length} recomendaciones` });
    }
    return resultado;
  } catch (err) {
    // Compensación: sin informe no debe quedar nada a medias
    if (creados.jugadores.length) await Jugador.deleteMany({ _id: { $in: creados.jugadores } });
    if (creados.filialId && creados.jugadores.length) await Club.updateOne({ _id: creados.filialId }, { $pull: { plantilla: { $in: creados.jugadores } } });
    await Empleado.updateOne({ _id: emp._id }, { $set: { estado: 'enMision', paisDestino: emp.paisDestino, fechaRegreso: emp.fechaRegreso, fechaInicioMision: emp.fechaInicioMision || null } });
    throw err;
  }
}

async function resolverMisiones(E) {
  const vencidas = await E.models.Empleado.find({ partidaId: E.partidaId, estado: 'enMision', fechaRegreso: { $lte: E.f } }).lean();
  for (const emp of vencidas) {
    try { const r = await resolverMision(E, emp); if (r) E.resumen.misiones.push(r); }
    catch (err) { E.resumen.errores.push({ paso: 'mision', empleadoId: emp._id, mensaje: err.message }); }
  }
}

// ---------- 2. Informe mensual del jefe de ojeadores ----------
async function informesMensuales(E) {
  if (!C.esDiaInformeMensual(E.f) || !E.clubUsuarioId) return;
  const { Empleado, Club, Jugador, InformeOjeo } = E.models;
  const club = (await Club.find({ _id: E.clubUsuarioId }).lean())[0];
  if (!club) return;
  const per = C.periodo(E.f);
  const yaHecho = await InformeOjeo.find({ partidaId: E.partidaId, clubId: club._id, tipo: 'oportunidades', periodo: per }).select('_id').lean();
  if (yaHecho.length) return;

  const jefe = (await Empleado.find({ partidaId: E.partidaId, clubActual: club._id, tipo: 'jefeOjeadores', estado: 'libre' }).lean())
    .find((e) => C.calidadEmpleado(e) >= M.JEFE.CALIDAD_MIN);
  if (!jefe) return;

  const cc = await E.contextoClub(club);
  const nivel = C.nivelDeteccion(jefe), crit = C.criterio(jefe, { total: 0 });
  const calidad = C.calidadEmpleado(jefe);
  const [nMin, nMax] = M.JEFE.INFORMES;
  const n = Math.round(nMin + (nMax - nMin) * Math.min(1, Math.max(0, (calidad - M.JEFE.CALIDAD_MIN) / (100 - M.JEFE.CALIDAD_MIN))));

  const hasta = C.sumarMeses(E.f, M.JEFE.CONTRATO_MESES);
  const js = await Jugador.find({
    partidaId: E.partidaId, estadoClub: { $in: ['primerEquipo', 'cedido', 'libre'] }, clubActual: { $nin: cc.propios }, _id: { $nin: cc.excluidos },
    $or: [{ finContrato: { $gte: E.f, $lte: hasta } }, { 'mercado.transferible': true }, { clubActual: null, estadoClub: 'libre' }]
  }).select('nombre edad posicionPrincipal valoracion potencial valorMercado finContrato clubActual mercado').lean();
  const reps = new Map((await Club.find({ partidaId: E.partidaId }).select('_id reputacion').lean()).map((c) => [sid(c._id), num(c.reputacion)]));
  const candidatos = js.filter((j) => num(j.edad) >= M.EDAD_ADULTO_MIN).map((j) => {
    const p = C.puntuarCandidato(j, cc.perfil);
    return { j, score: p.score, motivos: p.motivos, vis: C.visibilidad(j, j.clubActual ? reps.get(sid(j.clubActual)) : null, nivel) };
  });
  const elegidos = C.seleccionar(E.rng.fork(`mensual:${per}`), candidatos, n, crit);

  try {
    const informe = await InformeOjeo.create({
      partidaId: E.partidaId, clubId: club._id, tipo: 'oportunidades', ojeadorTipo: 'jefeOjeadores', empleadoId: jefe._id, empleadoNombre: jefe.nombre,
      fecha: E.f, periodo: per, nivelDeteccion: Math.round(nivel), criterio: Math.round(crit * 100),
      hallazgos: elegidos.map((c) => hallazgoDe(c.j, 'oportunidad', c)).sort((a, b) => b.afinidad - a.afinidad)
    });
    E.resumen.informesMensuales.push({ clubId: club._id, informeId: informe._id, periodo: per, hallazgos: elegidos.length });
    E.resumen.buzon.push({ tipo: 'informeOjeo', informeId: informe._id, clubId: club._id, titulo: `Oportunidades de mercado de ${per}: ${elegidos.length} jugadores` });
  } catch (err) {
    if (!(err && err.code === 11000)) throw err;   // otro proceso ya lo creó
  }
}

// ---------- 3. Entrenador principal del FILIAL (semanal) ----------
/**
 * El entrenadorPrincipal cuyo clubActual es el filial reparte XP extra y sube la profesionalidad de los sub-20 del filial y de su matriz.
 * (Si el usuario dirige el filial, él ocupa ese puesto y no hay Empleado: no hay bonus. Si hay varios filiales de una matriz, manda el real.)
 */
async function entrenadoresFilial(E) {
  if (!C.esDiaCantera(E.f)) return;
  const { Empleado, Club, Jugador } = E.models;
  const T = M.ENTRENADOR_FILIAL;
  const claim = await E.col.updateOne({ _id: E.pidNativo, 'ojeo.ultimaSemanaCantera': { $ne: C.claveDia(E.f) } }, { $set: { 'ojeo.ultimaSemanaCantera': C.claveDia(E.f) } });
  if (acertados(claim) !== 1) return;

  const filiales = await Club.find({ partidaId: E.partidaId, esFilial: true }).select('_id clubMatriz esCanteraVirtual').lean();
  if (!filiales.length) return;
  const coaches = await Empleado.find({
    partidaId: E.partidaId, tipo: 'entrenadorPrincipal', estado: 'libre', clubActual: { $in: filiales.map((f) => f._id) }
  }).select('_id clubActual ficha').lean();
  if (!coaches.length) return;

  const coachDeFilial = new Map(coaches.map((c) => [sid(c.clubActual), c]));
  const coachDeClub = new Map();   // filial._id → coach  y  matriz._id → coach
  for (const fl of filiales) { const c = coachDeFilial.get(sid(fl._id)); if (c) coachDeClub.set(sid(fl._id), c); }
  for (const fl of [...filiales].sort((a, b) => Number(!!b.esCanteraVirtual) - Number(!!a.esCanteraVirtual))) {   // reales primero
    const c = coachDeFilial.get(sid(fl._id));
    if (c && fl.clubMatriz && !coachDeClub.has(sid(fl.clubMatriz))) coachDeClub.set(sid(fl.clubMatriz), c);
  }

  const jugadores = await Jugador.find({
    partidaId: E.partidaId, clubActual: { $in: [...coachDeClub.keys()] }, estadoClub: { $in: ['primerEquipo', 'cantera', 'cedido'] }
  }).select('_id edad fechaNacimiento posicionPrincipal personalidad.profesionalidad clubActual').lean();

  const ops = [];
  let xpTotal = 0, subidasProf = 0, n = 0;
  for (const j of jugadores) {
    const edad = edadA(j, E.f);
    if (edad >= T.EDAD_MAX + 1) continue;
    const coach = coachDeClub.get(sid(j.clubActual));
    const fi = coach.ficha || {};
    const desarrollo = num(fi.desarrolloJovenes, 40);
    const pedagogia = num(fi.pedagogia, desarrollo);   // partidas antiguas: el principal no tenía `pedagogia`
    const nivel = 0.6 * desarrollo + 0.4 * pedagogia;
    const xp = (T.XP_BASE + T.XP_POR_NIVEL * nivel) * (1 + T.XP_BONUS_EDAD * Math.max(0, T.EDAD_MAX - edad));
    const reparto = j.posicionPrincipal === 'POR' ? T.REPARTO.portero : T.REPARTO.campo;
    const inc = {};
    for (const [area, w] of Object.entries(reparto)) inc[`entrenamiento.xp.${area}`] = Math.round(xp * w * 10) / 10;
    ops.push({ updateOne: { filter: { _id: j._id }, update: { $inc: inc } } });
    xpTotal += xp; n++;

    const disciplina = 0.5 * num(fi.disciplina, 40) + 0.5 * pedagogia;
    const rngJ = E.rng.fork(`prof:${C.claveDia(E.f)}:${j._id}`);
    if (rngJ.chance(T.PROFESIONALIDAD.PROB_BASE + T.PROFESIONALIDAD.PROB_POR_NIVEL * (disciplina / 100))) {
      ops.push({ updateOne: { filter: { _id: j._id, 'personalidad.profesionalidad': { $lt: T.PROFESIONALIDAD.CAP } }, update: { $inc: { 'personalidad.profesionalidad': 1 } } } });
      subidasProf++;
    }
  }
  if (ops.length) await Jugador.bulkWrite(ops);
  E.resumen.cantera = { entrenadores: new Set(coaches.map((c) => sid(c._id))).size, jugadores: n, xpTotal: Math.round(xpTotal), subidasProfesionalidad: subidasProf };
}

// ---------- 4. Matriz (IA) ↔ filial del USUARIO ----------
const REFS_TACTICA = ['capitan', 'penaltis', 'faltasIzquierda', 'faltasDerecha', 'faltasLejanas', 'cornersIzquierda', 'cornersDerecha'];

/** Convocatoria de 1 partido o ascenso definitivo de un jugador del filial. Devuelve true si se aplicó. */
async function reservarAscenso(E) {
  const F = M.FILIAL, anioT = C.anioTemporada(E.f);
  await E.col.updateOne({ _id: E.pidNativo, 'ojeo.anioAscensos': { $ne: anioT } }, { $set: { 'ojeo.anioAscensos': anioT, 'ojeo.ascensosFilial': 0 } });
  const r = await E.col.updateOne({ _id: E.pidNativo, 'ojeo.anioAscensos': anioT, 'ojeo.ascensosFilial': { $lt: F.MAX_ASCENSOS_TEMPORADA } }, { $inc: { 'ojeo.ascensosFilial': 1 } });
  return acertados(r) === 1;
}

async function ascenderJugador(E, rng, j, matriz, filial) {
  const { Jugador, Club } = E.models;
  const anios = eco.aniosContratoJugador(rng, { edad: j.edad, esFilial: false, ca: j.valoracion, repClub: num(matriz.reputacion) });
  const ocupados = await E.ocupados(matriz._id);
  const dorsal = asignarDorsal(rng, j.posicionPrincipal, 'suplente', ocupados);
  ocupados.add(dorsal);
  const salario = eco.salarioJugador({ ca: j.valoracion, pa: j.potencial, edad: j.edad, repClub: num(matriz.reputacion), ambicion: j.ambicion != null ? j.ambicion : 50, esFilial: false, pais: matriz.pais });
  const finContrato = eco.finContrato(E.f, anios);
  await Jugador.updateOne({ _id: j._id }, { $set: {
    clubActual: matriz._id, estadoClub: 'primerEquipo', rolEquipo: 'suplente', 'mercado.transferible': false, dorsal, salario, finContrato, fechaFinContratoOriginal: finContrato,
    fechaUltimoFichaje: E.f, convocatoria: null
  } });
  await Club.updateOne({ _id: filial._id }, { $pull: { plantilla: j._id, 'tactica.titulares': j._id, 'tactica.suplentes': j._id, 'tactica.reservas': j._id } });
  for (const ref of REFS_TACTICA) await Club.updateOne({ _id: filial._id, [`tactica.${ref}`]: j._id }, { $set: { [`tactica.${ref}`]: null } });
  // Igual que meterEnClub/ajustarSueldos del mercado: reservas + fuera de objetivos, y el margen salarial pasa del filial a la matriz
  await Club.updateOne({ _id: matriz._id }, { $addToSet: { plantilla: j._id, 'tactica.reservas': j._id }, $pull: { listaObjetivos: j._id }, $inc: { presupuestoSalarios: -salario } });
  await Club.updateOne({ _id: filial._id }, { $inc: { presupuestoSalarios: num(j.salario) } });
}

async function convocatoriasMatriz(E) {
  if (!E.clubUsuarioId) return;
  const { Jugador, Club } = E.models;
  // Caducidad de seguridad de convocatorias que el motor de partidos no consumió
  await Jugador.updateMany({ partidaId: E.partidaId, 'convocatoria.expira': { $lte: E.f } }, { $set: { convocatoria: null } });
  if (!C.esDiaMatrizFilial(E.f)) return;

  const filial = (await Club.find({ _id: E.clubUsuarioId }).select('_id nombre esFilial clubMatriz').lean())[0];
  if (!filial || !filial.esFilial || !filial.clubMatriz) return;
  const matriz = (await Club.find({ _id: filial.clubMatriz }).select('_id nombre reputacion pais').lean())[0];
  if (!matriz) return;

  const claim = await E.col.updateOne({ _id: E.pidNativo, 'ojeo.ultimaSemanaFilial': { $ne: C.claveDia(E.f) } }, { $set: { 'ojeo.ultimaSemanaFilial': C.claveDia(E.f) } });
  if (acertados(claim) !== 1) return;

  const F = M.FILIAL, rng = E.rng.fork(`matrizFilial:${C.claveDia(E.f)}`);
  const primer = await Jugador.find({ partidaId: E.partidaId, clubActual: matriz._id, estadoClub: { $in: ['primerEquipo', 'cedido'] } }).select('posicionPrincipal valoracion').lean();
  const perfil = C.perfilClub(primer, matriz, E.f);
  const enPlantilla = primer.length;
  const convocadosYa = await Jugador.countDocuments({ partidaId: E.partidaId, 'convocatoria.clubId': matriz._id });   // jugadores del filial ya convocados

  const cantera = await Jugador.find({
    partidaId: E.partidaId, clubActual: filial._id, estadoClub: { $in: ['cantera', 'primerEquipo'] }, 'convocatoria.clubId': { $exists: false }
  }).select('nombre edad posicionPrincipal valoracion potencial ambicion salario convocatoria').lean();

  // Referencia: el jugador nº PROFUNDIDAD de su posición en la matriz (si no hay suficientes, la media del equipo)
  const refDe = (j) => { const l = perfil.porPos[j.posicionPrincipal] || []; const p = M.NECESIDAD.PROFUNDIDAD[j.posicionPrincipal] || 2; return l.length >= p ? l[p - 1] : perfil.nivel - 8; };
  const cand = cantera.filter((j) => !j.convocatoria).map((j) => ({ j, d: num(j.valoracion) - refDe(j) })).sort((a, b) => b.d - a.d);

  const avisos = [];
  // 1) Ascenso definitivo
  const asc = cand.find((c) => num(c.j.edad) <= F.EDAD_MAX_ASCENSO && c.d >= F.MARGEN_ASCENSO);
  if (asc && enPlantilla < F.MAX_PLANTILLA_MATRIZ && rng.chance(F.PROB_ASCENSO) && await reservarAscenso(E)) {
    await ascenderJugador(E, rng, asc.j, matriz, filial);
    avisos.push({ tipo: 'ascensoFilial', clubId: filial._id, jugadorId: asc.j._id, titulo: `${matriz.nombre} asciende a ${asc.j.nombre} al primer equipo` });
    cand.splice(cand.indexOf(asc), 1);
  }
  // 2) Convocatoria para 1 partido
  const conv = cand.find((c) => c.d >= F.MARGEN_CONVOCATORIA);
  if (conv && convocadosYa < F.MAX_CONVOCADOS && rng.chance(F.PROB_CONVOCATORIA)) {
    const expira = new Date(E.f); expira.setDate(expira.getDate() + F.CONVOCATORIA_DIAS);
    await Jugador.updateOne({ _id: conv.j._id }, { $set: { convocatoria: { clubId: matriz._id, desde: E.f, expira, partidosRestantes: 1 } } });
    avisos.push({ tipo: 'convocatoriaFilial', clubId: filial._id, jugadorId: conv.j._id, titulo: `${matriz.nombre} convoca a ${conv.j.nombre} para su próximo partido` });
  }
  E.resumen.buzon.push(...avisos);
}

/** Jugadores del filial convocados temporalmente por la matriz (para que alineación/motor los vea disponibles en el primer equipo y no en el filial). */
async function convocadosDe(models, partidaId, matrizId) {
  return models.Jugador.find({ partidaId, 'convocatoria.clubId': matrizId }).select('_id clubActual convocatoria').lean();
}
/** Llamar tras jugar la matriz un partido: cierra las convocatorias de ese club (1 partido). */
async function consumirConvocatorias(models, partidaId, matrizId) {
  return models.Jugador.updateMany({ partidaId, 'convocatoria.clubId': matrizId }, { $set: { convocatoria: null } });
}

// ---------- API ----------
/**
 * Procesa un día de ojeo y cantera. No lanza: los errores de cada parte se devuelven en `errores`.
 * @param opciones { semilla? }
 * @returns { fecha, misiones[], informesMensuales[], cantera, buzon[] (avisos para el usuario), errores[] }
 */
async function procesarDiaOjeo({ models, partidaId, fecha, clubUsuarioId = null, opciones = {} }) {
  const E = crearEntorno({ models, partidaId, fecha, clubUsuarioId, opciones });
  for (const [paso, fn] of [['misiones', resolverMisiones], ['informesMensuales', informesMensuales], ['entrenadoresFilial', entrenadoresFilial], ['convocatoriasMatriz', convocatoriasMatriz]]) {
    try { await fn(E); } catch (err) { E.resumen.errores.push({ paso, mensaje: err.message }); }
  }
  return E.resumen;
}

module.exports = { procesarDiaOjeo, convocadosDe, consumirConvocatorias };
