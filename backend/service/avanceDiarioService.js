'use strict';
/** Orquesta un día de juego para todos los clubes de una partida. */
const mongoose = require('mongoose');
const Jugador = require('../models/jugador');
const Empleado = require('../models/empleado');
const PlanEntrenamiento = require('../models/planEntrenamiento');
const EstadoSimulacion = require('../models/estadoSimulacion');
const B = require('../config/staffBalance');
const { calcularEfectos, idiomaDelClub, clamp, norm } = require('./staffEffectsService');
const lesiones = require('./lesionesService');
const { entrenarJugador } = require('./entrenamientoService');
const adaptador = require('./adaptadorPartido');
const SESIONES = require('../config/sesiones');
const { sesionDelDia, soloDia } = require('./calendarioEntreno');

const DIA = 86_400_000;
const PLAN_BASE = { intensidad: 'media' };
const CAMPOS_ESTADO = ['lesion', 'diasBaja', 'diasBajaEstimados', 'energia', 'familiaridadTactica',
  'adaptacion', 'adaptacionFichaje', 'moral'];

/** Marca el día como procesado. Devuelve null si ya lo estaba. */
async function reservarDia(partidaId, dia) {
  try {
    return await EstadoSimulacion.findOneAndUpdate(
      { partidaId, $or: [{ ultimoDia: null }, { ultimoDia: { $lt: dia } }] },
      { $set: { ultimoDia: dia } },
      { upsert: true, new: true }
    ).lean();
  } catch (e) {
    if (e.code === 11000) return null;
    throw e;
  }
}

/** Partidos jugados en los últimos días que aún no han generado desgaste ni moral. */
async function partidosPendientes(partidaId, dia, procesados) {
  const Partido = mongoose.models.Partido; // ya registrado por tu aplicación
  if (!Partido) return [];
  return Partido.find({
    partidaId,
    jugado: true,
    fecha: { $gte: new Date(dia.getTime() - 3 * DIA), $lt: new Date(dia.getTime() + 2 * DIA) },
    _id: { $nin: procesados }
  }).sort({ fecha: 1 }).lean();
}

function normalizar(j) {
  j.estado ||= {};
  const e = j.estado;
  e.energia ??= 100;
  e.moral ??= 100;
  e.diasBaja ??= 0;
  e.diasBajaEstimados ??= 0;
  e.familiaridadTactica ??= 50;
  e.adaptacion ??= 100;
  return j;
}

function actualizarAdaptacion(j, ctx) {
  const A = B.adaptacion;
  const e = j.estado;
  const { idioma, fx, plantilla, fecha } = ctx;
  if (!idioma) return;
  const habla = (j.idiomas || []).some((i) => norm(i) === norm(idioma));

  const fichaje = j.fechaUltimoFichaje ? new Date(j.fechaUltimoFichaje) : null;
  if (fichaje && fichaje.getTime() !== new Date(e.adaptacionFichaje || 0).getTime()) {
    e.adaptacionFichaje = fichaje;
    const reciente = fecha - fichaje < A.diasVentana * DIA;
    e.adaptacion = !habla && reciente
      ? A.inicialSinIdioma + (j.personalidad?.adaptabilidad ?? 50) * 0.3
      : 100;
  }
  if (e.adaptacion >= 100) return;

  const comparte = (lista) => (j.idiomas || []).some((i) => lista.has(norm(i)));
  const companeros = new Set(plantilla.filter((c) => c !== j).flatMap((c) => (c.idiomas || []).map(norm)));
  const ritmo = A.porDia * (0.5 + (j.personalidad?.adaptabilidad ?? 50) / 100) *
    (1 + (habla ? 1 : 0) + A.bonusPsicologo * fx.psicologo +
      (comparte(fx.idiomasStaff) ? A.bonusStaffIdioma : 0) +
      (comparte(companeros) ? A.bonusCompanerosIdioma : 0));
  e.adaptacion = clamp(e.adaptacion + ritmo);
  if (e.adaptacion >= 100 && !habla) (j.idiomas ||= []).push(idioma); // ya se defiende en el idioma
}

function aplicarPartido(j, minutos, ctx) {
  const factor = minutos / 90;
  const antes = j.estado.energia;
  j.estado.energia = clamp(antes - B.energia.costePartido * factor);
  if (!j.estado.lesion && ctx.rng() < lesiones.probabilidad(j, B.lesiones.probPartido * factor, ctx.fx)) {
    lesiones.registrarLesion(j, ctx.fx, ctx.rng, ctx.fecha);
  }
}

function aplicarResultado(plantilla, res, fx) {
  if (!res) return;
  let cambio = B.moral[res];
  if (cambio < 0) cambio *= fx.moral.factorCaida;
  for (const j of plantilla) j.estado.moral = clamp(j.estado.moral + cambio);
}

function diaJugador(j, ctx) {
  const e = j.estado;
  const { fx, plan, rng, fecha } = ctx;
  const teniaLesion = Boolean(e.lesion);
  if (!ctx.lesionadosHoy.has(j)) lesiones.avanzarLesion(j, fx, rng, fecha);

  let energia = e.energia + B.energia.recuperacionDiaria * fx.recuperacionEnergia;
  if (!teniaLesion && ctx.sesion !== 'partido' && !ctx.jugaron.has(j)) {
    // El fisio detecta jugadores al límite y los manda a recuperar
    const protegido = e.energia < 60 && rng() < fx.deteccionFatiga;
    const sesion = SESIONES[protegido ? 'recuperacion' : ctx.sesion];
    energia -= sesion.cansancio > 0
      ? sesion.cansancio * B.lesiones.intensidad[plan.intensidad] * fx.fatigaEntreno
      : sesion.cansancio * fx.recuperacionEnergia;
    const base = B.lesiones.probEntreno * sesion.riesgo * B.lesiones.intensidad[plan.intensidad];
    if (rng() < lesiones.probabilidad(j, base, fx)) lesiones.registrarLesion(j, fx, rng, fecha);
    entrenarJugador(j, sesion, plan.intensidad, fx, rng, { conStaff: ctx.esFilial || j.estadoClub !== 'cantera' });
  }
  e.energia = clamp(energia);
}

function semanaClub(ctx) {
  const { fx, plantilla, rng } = ctx;

  for (const j of plantilla) {
    const deficit = B.moral.suelo - j.estado.moral; // cuanto más hundido, más rebota
    if (deficit > 0) j.estado.moral = clamp(j.estado.moral + fx.moral.recuperacion + 0.1 * deficit, 0, B.moral.suelo);
    if (j.estado.adaptacion < 60) j.estado.moral = clamp(j.estado.moral - 2 * fx.moral.factorCaida);
  }

  const R = B.moral.roce;
  for (const _emp of fx.temperamentales) {
    if (!plantilla.length || rng() >= R.probSemanal * (1 - 0.6 * fx.moral.conflictos)) continue;
    const bolsa = [...plantilla];
    for (let i = 0; i < R.afectados && bolsa.length; i++) {
      const [j] = bolsa.splice(Math.floor(rng() * bolsa.length), 1);
      j.estado.moral = clamp(j.estado.moral - R.caida * (1 - 0.5 * fx.moral.conflictos));
    }
  }
}

/** Convierte un jugador modificado en una operación de bulkWrite (solo campos tocados). */
function operacion(j) {
  const $set = {};
  for (const c of CAMPOS_ESTADO) if (j.estado[c] !== undefined) $set[`estado.${c}`] = j.estado[c];
  $set.idiomas = j.idiomas || [];
  if (j.entrenamiento?.xp) $set['entrenamiento.xp'] = j.entrenamiento.xp;
  // `mejoras` = rutas que el entrenamiento ha tocado: atributos.x.y, piernaMala, familiaridadPosiciones, posicionesSecundarias...
  for (const ruta of new Set(j.mejoras || [])) $set[ruta] = ruta.split('.').reduce((o, k) => o?.[k], j);
  const update = { $set };
  if (j.nuevaLesion) update.$push = { 'lesiones.historial': j.nuevaLesion };
  return { updateOne: { filter: { _id: j._id }, update } };
}

/**
 * Llamar UNA vez por día de juego, después de simular los partidos de ese día.
 * @returns { omitido } o { jugadores, partidos, nuevasLesiones }
 */
async function procesarDia(partidaId, fecha, { rng = Math.random } = {}) {
  const dia = soloDia(new Date(fecha));
  const estado = await reservarDia(partidaId, dia);
  if (!estado) return { omitido: true };

  const semanal = dia.getUTCDay() === 1; // moral y roces se revisan los lunes
  const campos = '-statsTemporada -derechosVenta -recompra -cesion -lesiones.historial';
  const Club = mongoose.models.Club;

  const [jugadores, empleados, planes, partidos] = await Promise.all([
    Jugador.find({ partidaId }).select(campos).lean(),
    Empleado.find({ partidaId, clubActual: { $ne: null }, finContrato: { $gte: dia } }).lean(),
    PlanEntrenamiento.find({ partidaId }).lean(),
    partidosPendientes(partidaId, dia, estado.partidosProcesados || [])
  ]);

  const plantillas = new Map();
  const staff = new Map();
  const agrupar = (mapa, clave, v) => { if (!mapa.has(clave)) mapa.set(clave, []); mapa.get(clave).push(v); };
  for (const j of jugadores) agrupar(plantillas, String(j.clubActual || 'libre'), normalizar(j));
  for (const e of empleados) agrupar(staff, String(e.clubActual), e);

  const clubes = Club
    ? await Club.find({ _id: { $in: [...plantillas.keys()].filter((k) => k !== 'libre') } }).lean()
    : [];
  const clubPorId = new Map(clubes.map((c) => [String(c._id), c]));
  const planPorId = new Map(planes.map((p) => [String(p.clubId), p]));

  const Partido = mongoose.models.Partido;
  const agenda = Partido ? await Partido.find({
    partidaId, fecha: { $gte: new Date(dia.getTime() - 3 * DIA), $lt: new Date(dia.getTime() + 4 * DIA) }
  }).sort({ fecha: 1 }).lean() : [];

  let nuevasLesiones = 0;
  for (const [clubId, todos] of plantillas) {
    // En un filial (real o virtual) todos son canteranos pero ES su plantilla: juega, se cansa, se lesiona y entrena con el staff del filial
    const esFilial = Boolean(clubPorId.get(clubId)?.esFilial);
    const plantilla = esFilial ? todos : todos.filter((j) => j.estadoClub !== 'cantera');
    const cantera = esFilial ? [] : todos.filter((j) => j.estadoClub === 'cantera');
    const plan = { ...PLAN_BASE, ...planPorId.get(clubId) };
    const fx = calcularEfectos(staff.get(clubId), plantilla, plan);
    const libre = clubId === 'libre';
    const fechasClub = agenda
      .filter((p) => [p.equipoLocal, p.equipoVisitante].some((id) => String(id) === clubId))
      .map((p) => soloDia(new Date(p.fecha)));
    const ctx = {
      sesion: sesionDelDia(dia, fechasClub, plan),
      fx, plan, rng, fecha: dia, plantilla, cantera, esFilial,
      idioma: libre ? null : idiomaDelClub(clubPorId.get(clubId), plantilla),
      jugaron: new Set(), lesionadosHoy: new Set()
    };

    for (const p of partidos) {
      if (libre || ![p.equipoLocal, p.equipoVisitante].some((id) => String(id) === clubId)) continue;
      for (const { jugador, minutos } of adaptador.participantes(p, clubId, plantilla)) {
        aplicarPartido(jugador, minutos, ctx);
        ctx.jugaron.add(jugador);
        if (jugador.nuevaLesion) ctx.lesionadosHoy.add(jugador);
      }
      aplicarResultado(plantilla, adaptador.resultado(p, clubId), fx);
    }

    for (const j of todos) {
      if (libre) lesiones.avanzarLesion(j, fx, rng, dia);
      else {
        actualizarAdaptacion(j, ctx);
        diaJugador(j, ctx);
      }
    }
    if (semanal && !libre) semanaClub(ctx);
    nuevasLesiones += todos.filter((j) => j.nuevaLesion).length;
  }

  const ops = jugadores.map(operacion);
  if (ops.length) await Jugador.bulkWrite(ops, { ordered: false });
  if (partidos.length) {
    await EstadoSimulacion.updateOne({ partidaId },
      { $push: { partidosProcesados: { $each: partidos.map((p) => p._id), $slice: -3000 } } });
  }
  return { jugadores: ops.length, partidos: partidos.length, nuevasLesiones };
}

module.exports = { procesarDia };
