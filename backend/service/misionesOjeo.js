'use strict';
/**
 * FASE 2 · Misiones de ojeo y cantera (orquestación en BD). La lógica de decisión es pura y vive en:
 *   service/ojeoCriterios.js (nivel, bonus, puntuación, selección)  y  service/generadorCamadas.js (fábricas de jugadores).
 *
 * procesarDiaOjeo() se llama una vez por cada día simulado y hace, en este orden:
 *   1. resolverMisiones      ojeador / ojeadorCantera / jefeOjeadores cuya fechaRegreso ya llegó → estado 'libre' + InformeOjeo.
 *   2. informesMensuales     día 1 de cada mes: informe de "oportunidades de mercado" del jefeOjeadores (club del usuario).
 *   3. entrenadoresCantera   cada semana: XP extra a los sub-20 del club y su filial + profesionalidad.
 *
 * Idempotencia: una misión se "reclama" con un updateOne atómico (enMision → libre) antes de generar nada; el informe mensual
 * tiene índice único (club, mes); la semana de cantera se reclama en Partida.ojeo.ultimaSemanaCantera.
 * Si algo falla tras reclamar una misión, se compensa (se borran los jugadores creados y el ojeador vuelve a 'enMision').
 *
 * models = { Jugador, Empleado, Club, Partida, InformeOjeo }
 */
const mongoose = require('mongoose');
const { crearRng } = require('../lib/rngSemillaJugEmp');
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
    _nombres: null, _filiales: new Map(), _ocupados: new Map()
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

  /** Filial / cantera virtual del club (se prefiere la filial real). */
  E.filialDe = async (club) => {
    const k = sid(club._id);
    if (!E._filiales.has(k)) {
      const fs = await Club.find({ partidaId, clubMatriz: club._id, esFilial: true }).select('_id nombre esCanteraVirtual').lean();
      E._filiales.set(k, fs.find((c) => !c.esCanteraVirtual) || fs[0] || null);
    }
    return E._filiales.get(k);
  };
  E.ocupados = async (filialId) => {
    const k = sid(filialId);
    if (!E._ocupados.has(k)) E._ocupados.set(k, new Set((await Jugador.find({ partidaId, clubActual: filialId }).select('dorsal').lean()).map((j) => j.dorsal).filter(Boolean)));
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

// ---------- Ojeo de cantera (ojeadorCantera) ----------
async function ojeoCantera(E, ctx, emp, club, pais, nivel, criterio, bonus, creados) {
  const { Jugador, Club } = E.models;
  const rng = ctx.rng;
  const cc = await E.contextoClub(club);
  const nProm = C.numeroInforme(rng, M.INFORME_CANTERA, bonus);
  const pGen = camadas.probabilidadHallazgoOjeo('ojeadorCantera', nivel);   // 70-80 % por promesa: juvenil nuevo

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

  // Nuevos: juveniles a prueba en la cantera del club (si no tiene, quedan libres en el radar)
  const filial = await E.filialDe(club);
  const nuevos = [];
  for (let i = 0; i < nGen; i++) {
    const j = camadas.generarJuvenilOjeado(ctx, pais, nivel);
    j.partidaId = E.partidaId;
    if (filial) await fichaACantera(E, ctx, j, club, filial);
    nuevos.push(j);
  }
  const docs = nuevos.length ? await Jugador.insertMany(nuevos) : [];
  docs.forEach((d) => creados.jugadores.push(d._id));
  if (filial && docs.length) {
    await Club.updateOne({ _id: filial._id }, { $push: { plantilla: { $each: docs.map((d) => d._id) } } });
    creados.filialId = filial._id;
  }

  const hallazgos = [
    ...elegidos.map((c) => hallazgoDe(c.j, 'juvenilExistente', c)),
    ...docs.map((d) => hallazgoDe(d, 'juvenilNuevo', C.puntuarPromesa(d), { incorporado: !!filial }))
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
  const club = (await Club.find({ _id: emp.clubActual }).lean())[0];
  if (!club) return { ...base, informeId: null, sinInforme: true };

  const creados = { jugadores: [], filialId: null };
  try {
    const pais = emp.paisDestino;
    const meses = emp.fechaInicioMision ? C.mesesEntre(emp.fechaInicioMision, emp.fechaRegreso) : 0;
    const bonus = C.bonusMision(emp, pais);
    const nivel = C.nivelDeteccion(emp);
    const criterio = C.criterio(emp, bonus, meses);
    const ctx = { rng: E.rng.fork(`mision:${emp._id}:${C.claveDia(E.f)}`), fechaPartida: E.f, nombresUsados: await E.nombres() };

    const r = emp.tipo === 'ojeadorCantera'
      ? await ojeoCantera(E, ctx, emp, club, pais, nivel, criterio, bonus, creados)
      : await ojeoAdulto(E, ctx, emp, club, pais, nivel, criterio, bonus, creados);

    const informe = await InformeOjeo.create({
      partidaId: E.partidaId, clubId: club._id, tipo: 'mision', ojeadorTipo: emp.tipo, empleadoId: emp._id, empleadoNombre: emp.nombre,
      paisDestino: pais, fecha: E.f, fechaInicioMision: emp.fechaInicioMision || null, duracionMeses: meses || null,
      bonus, nivelDeteccion: Math.round(nivel), criterio: Math.round(criterio * 100), hallazgos: r.hallazgos
    });
    const resultado = { ...base, informeId: informe._id, clubId: club._id, hallazgos: r.hallazgos.length, generados: r.generados, cupoAgotado: r.cupoAgotado, bonus: bonus.total };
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

// ---------- 3. Entrenadores de cantera (semanal) ----------
async function entrenadoresCantera(E) {
  if (!C.esDiaCantera(E.f)) return;
  const { Empleado, Club, Jugador } = E.models;
  const T = M.ENTRENADOR_CANTERA;
  const claim = await E.col.updateOne({ _id: E.pidNativo, 'ojeo.ultimaSemanaCantera': { $ne: C.claveDia(E.f) } }, { $set: { 'ojeo.ultimaSemanaCantera': C.claveDia(E.f) } });
  if (acertados(claim) !== 1) return;

  const coaches = await Empleado.find({ partidaId: E.partidaId, tipo: 'entrenadorCantera', estado: 'libre', clubActual: { $ne: null } }).select('_id clubActual ficha').lean();
  if (!coaches.length) return;
  const matrizIds = coaches.map((c) => c.clubActual);
  const filiales = await Club.find({ partidaId: E.partidaId, esFilial: true, clubMatriz: { $in: matrizIds } }).select('_id clubMatriz').lean();
  const coachDeClub = new Map(coaches.map((c) => [sid(c.clubActual), c]));
  for (const fl of filiales) { const c = coachDeClub.get(sid(fl.clubMatriz)); if (c) coachDeClub.set(sid(fl._id), c); }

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
    const nivel = 0.6 * num(fi.desarrolloJovenes, 40) + 0.4 * num(fi.pedagogia, 40);
    const xp = (T.XP_BASE + T.XP_POR_NIVEL * nivel) * (1 + T.XP_BONUS_EDAD * Math.max(0, T.EDAD_MAX - edad));
    const reparto = j.posicionPrincipal === 'POR' ? T.REPARTO.portero : T.REPARTO.campo;
    const inc = {};
    for (const [area, w] of Object.entries(reparto)) inc[`entrenamiento.xp.${area}`] = Math.round(xp * w * 10) / 10;
    ops.push({ updateOne: { filter: { _id: j._id }, update: { $inc: inc } } });
    xpTotal += xp; n++;

    const disciplina = 0.5 * num(fi.disciplina, 40) + 0.5 * num(fi.pedagogia, 40);
    const rngJ = E.rng.fork(`prof:${C.claveDia(E.f)}:${j._id}`);
    if (rngJ.chance(T.PROFESIONALIDAD.PROB_BASE + T.PROFESIONALIDAD.PROB_POR_NIVEL * (disciplina / 100))) {
      ops.push({ updateOne: { filter: { _id: j._id, 'personalidad.profesionalidad': { $lt: T.PROFESIONALIDAD.CAP } }, update: { $inc: { 'personalidad.profesionalidad': 1 } } } });
      subidasProf++;
    }
  }
  if (ops.length) await Jugador.bulkWrite(ops);
  E.resumen.cantera = { entrenadores: coaches.length, jugadores: n, xpTotal: Math.round(xpTotal), subidasProfesionalidad: subidasProf };
}

// ---------- API ----------
/**
 * Procesa un día de ojeo y cantera. No lanza: los errores de cada parte se devuelven en `errores`.
 * @param opciones { semilla? }
 * @returns { fecha, misiones[], informesMensuales[], cantera, buzon[] (avisos para el usuario), errores[] }
 */
async function procesarDiaOjeo({ models, partidaId, fecha, clubUsuarioId = null, opciones = {} }) {
  const E = crearEntorno({ models, partidaId, fecha, clubUsuarioId, opciones });
  for (const [paso, fn] of [['misiones', resolverMisiones], ['informesMensuales', informesMensuales], ['entrenadoresCantera', entrenadoresCantera]]) {
    try { await fn(E); } catch (err) { E.resumen.errores.push({ paso, mensaje: err.message }); }
  }
  return E.resumen;
}

module.exports = { procesarDiaOjeo };
