'use strict';
/**
 * Generador de UN empleado (staff). Todo lo específico de cada rol vive en config/roles.js.
 *
 * Modelo:
 *  - reputacionPersonal: prestigio de la persona (se correlaciona con el club, pero con dispersión: promesas, veteranos en declive, gangas).
 *  - calidad (Q) del rol: media ponderada de su ficha. Cada rol tiene su propio vector de atributos (con efectos en el juego).
 *  - perfil: especialización que rompe la planitud (fortalezas/debilidades). Nadie es excelente en todo.
 *  - experiencia/licencia/carrera: coherentes con la edad y la calidad.
 *  - `atributos` (legacy): campos antiguos derivados de la ficha para no romper el resto de tu juego mientras migras.
 */
const { clamp } = require('../lib/rngSemillaJugEmp');
const ROLES = require('../config/roles');
const { PAISES, normalizarPais } = require('../config/paises');
const { ESTILOS, MENTALIDADES, FILTROS_ESTILOS, FILOSOFIA_POR_ESTILO } = require('../config/tacticas');
const { generarPersona, etiquetaPersonalidad } = require('./persona');
const eco = require('./economia');

const ESCALON_LICENCIA = ['sinLicencia', 'C', 'B', 'A', 'Pro'];

function generarLicencia(rng, Q, edad) {
  const pesos = Q >= 72 ? { Pro: 0.6, A: 0.35, B: 0.05 } : Q >= 55 ? { Pro: 0.2, A: 0.5, B: 0.25, C: 0.05 } : { A: 0.15, B: 0.45, C: 0.35, sinLicencia: 0.05 };
  let l = rng.weighted(pesos);
  const minEdad = { Pro: 38, A: 31, B: 26, C: 22, sinLicencia: 0 };
  while (edad < minEdad[l]) l = ESCALON_LICENCIA[ESCALON_LICENCIA.indexOf(l) - 1];
  return l;
}

function generarCarrera(rng, cfg, Q) {
  const exJugador = rng.chance(cfg.licencia ? 0.45 : 0.12);
  if (!exJugador) return { exJugador: false, nivel: 'ninguna', bonusReputacion: 0 };
  const nivel = rng.weighted({ elite: Q > 65 ? 0.25 : 0.08, profesional: 0.5, semiprofesional: 0.25 });
  return { exJugador: true, nivel, bonusReputacion: { elite: 8, profesional: 3, semiprofesional: 0 }[nivel] };
}

function generarFicha(rng, cfg, Q) {
  const perfil = rng.weighted(cfg.perfiles, (p) => p.peso);
  const nombres = Object.keys(cfg.atributos);
  const v = {};
  for (const a of nombres) v[a] = Q + rng.gauss(0, 7) + (perfil.fuertes.includes(a) ? 12 : 0) - (perfil.debiles.includes(a) ? 10 : 0);
  const pesoTotal = nombres.reduce((s, a) => s + cfg.atributos[a], 0);
  const media = () => nombres.reduce((s, a) => s + v[a] * cfg.atributos[a], 0) / pesoTotal;
  for (let i = 0; i < 4; i++) { const d = Q - media(); for (const a of nombres) v[a] = clamp(v[a] + d, 5, 98); }
  for (const a of nombres) v[a] = Math.round(v[a]);
  return { perfil, ficha: v, calidad: Math.round(media()) };
}

const REGIONES = [...new Set(Object.values(PAISES).map((p) => p.region))];
function especialidadOjeo(rng, paisClub) {
  const local = (PAISES[paisClub] || {}).region;
  const pesoRegion = (r) => Object.values(PAISES).filter((p) => p.region === r).reduce((s, p) => s + p.talento, 0) * (r === local ? 2.5 : 1);
  const region = rng.weighted(REGIONES, pesoRegion);
  const paises = Object.keys(PAISES).filter((p) => PAISES[p].region === region);
  const conocidos = [];
  while (conocidos.length < Math.min(paises.length, rng.int(2, 4))) {
    const p = rng.weighted(paises.filter((x) => !conocidos.includes(x)), (x) => PAISES[x].talento + 0.5);
    conocidos.push(p);
  }
  return { regionEspecialidad: region, paisesConocidos: conocidos };
}

function legacyAtributos(rng, tipo, f, { reputacion, experiencia, estiloClub, mentalidadClub, estiloPref, mentalidadPref, regionEspecialidad }) {
  const a = (...xs) => Math.round(xs.reduce((s, x) => s + x, 0) / xs.length);
  const base = () => Math.round(clamp(40 + rng.gauss(0, 9), 20, 62));
  const L = {
    nivelFisico: base(), nivelTecnico: base(), nivelTactico: base(), nivelPortero: base(),
    nivelPsicologico: base(), nivelMedico: base(), nivelRecuperacion: base(),
    nivelPrevencionLesiones: base(), nivelDeteccion: base(), nivelCantera: base(),
    motivacion: base(), desarrolloJovenes: base(), reputacion, experiencia,
    estiloJuego: estiloPref || rng.pick(ESTILOS), mentalidad: mentalidadPref || rng.pick(MENTALIDADES)
  };
  if (regionEspecialidad) L.regionEspecialidad = regionEspecialidad;
  switch (tipo) {
    case 'entrenadorPrincipal': Object.assign(L, { nivelTactico: f.tactica, nivelTecnico: a(f.tactica, f.desarrolloJovenes), motivacion: f.motivacion, desarrolloJovenes: f.desarrolloJovenes }); break;
    case 'segundoEntrenador': Object.assign(L, { nivelTactico: f.apoyoTactico, nivelTecnico: f.balonParado, motivacion: f.motivacion }); break;
    case 'preparadorFisico': Object.assign(L, { nivelFisico: a(f.cargaEntrenamiento, f.periodizacion), nivelPrevencionLesiones: f.prevencionLesiones }); break;
    case 'preparadorTecnico': L.nivelTecnico = f.tecnicaIndividual; break;
    case 'preparadorTactico': L.nivelTactico = f.planificacionTactica; break;
    case 'preparadorPorteros': L.nivelPortero = f.tecnicaPorteros; break;
    case 'psicologo': Object.assign(L, { nivelPsicologico: a(f.gestionMoral, f.manejoPresion), motivacion: f.gestionMoral }); break;
    case 'medico': Object.assign(L, { nivelMedico: a(f.diagnostico, f.rehabilitacion), nivelPrevencionLesiones: f.prevencionLesiones }); break;
    case 'fisio': Object.assign(L, { nivelRecuperacion: f.recuperacion, nivelPrevencionLesiones: f.prevencionLesiones }); break;
    case 'ojeador': Object.assign(L, { nivelDeteccion: a(f.deteccion, f.precision), nivelCantera: Math.round(f.deteccion * 0.5) }); break;
    case 'jefeOjeadores': L.nivelDeteccion = a(f.precisionInformes, f.intuicionTalento); break;
    case 'ojeadorCantera': Object.assign(L, { nivelDeteccion: Math.round(f.deteccion * 0.7), nivelCantera: f.deteccion }); break;
    case 'entrenadorCantera': Object.assign(L, { desarrolloJovenes: f.desarrolloJovenes, nivelTecnico: f.tecnicaIndividual }); break;
    default: break;
  }
  return L;
}

/**
 * @param ctx {rng, fechaPartida, nombresUsados}
 * @param p {tipo, club:{pais,reputacion}, estiloClub, mentalidadClub, libre?: boolean}
 */
function generarEmpleado(ctx, { tipo, club, estiloClub = 'ESTÁNDAR', mentalidadClub = 'EQUILIBRADA', libre = false, identidad = null }) {
  const { rng } = ctx;
  const cfg = ROLES[tipo];
  const [mu, sd, emin, emax] = cfg.edad;
  // `identidad` (opcional, todo parcial): fija datos ya conocidos (p. ej. un exjugador reconvertido). Sin ella, comportamiento idéntico al anterior.
  const id = identidad || {};
  const edad = id.edad != null ? id.edad : Math.round(clamp(rng.gauss(mu, sd), emin, emax));
  const z = (edad - mu) / sd;
  const repClub = club.reputacion;

  let reputacionPersonal = id.reputacion != null ? id.reputacion : repClub * 0.88 + 4 + cfg.prestigio + rng.gauss(0, 11) + (z < -0.8 ? -5 : z > 0.8 ? 4 : 0);
  let Q = clamp(reputacionPersonal * 0.8 + 12 + rng.gauss(0, 5) + (z < -0.8 ? 2 : z > 0.8 ? -3 : 0), 15, 96);

  const carrera = id.carrera ? { exJugador: !!id.carrera.exJugador, nivel: id.carrera.nivel || 'ninguna', bonusReputacion: 0 } : generarCarrera(rng, cfg, Q);
  reputacionPersonal = Math.round(clamp(reputacionPersonal + carrera.bonusReputacion, 12, 97));

  const persona = id.nombre
    ? { nombre: id.nombre, fechaNacimiento: id.fechaNacimiento, nacionalidad: id.nacionalidad, bandera: id.bandera, idiomas: id.idiomas, personalidad: id.personalidad }
    : generarPersona(ctx, { tipo: 'empleado', paisClub: club.pais, federacion: club.federacion, reputacion: repClub, calidad: Q, edad });
  const { perfil, ficha, calidad } = generarFicha(rng, cfg, Q);
  const anosExp = Math.max(0, edad - rng.gauss(31, 3));
  const experiencia = Math.round(clamp(anosExp * 2.6 + rng.gauss(0, 5) + (reputacionPersonal - 60) * 0.15, 5, 98));
  ficha.experiencia = experiencia;
  ficha.perfil = perfil.id;
  ficha.etiqueta = perfil.nombre;
  ficha.calidad = calidad;

  let estiloPref = null, mentalidadPref = null;
  if (tipo === 'entrenadorPrincipal') {
    estiloPref = rng.chance(0.85) ? estiloClub : rng.pick(ESTILOS);
    mentalidadPref = rng.chance(0.85) ? mentalidadClub : rng.pick(MENTALIDADES);
    ficha.estiloPreferido = estiloPref;
    ficha.mentalidadPreferida = mentalidadPref;
    ficha.formacionesPreferidas = rng.shuffle(FILTROS_ESTILOS[estiloPref]).slice(0, 2);
    ficha.filosofia = Object.fromEntries(Object.entries(FILOSOFIA_POR_ESTILO[estiloPref]).map(([k, v]) => [k, Math.round(clamp(v + rng.gauss(0, 8), 5, 98))]));
  }
  let ojeo = {};
  if (tipo === 'ojeador' || tipo === 'ojeadorCantera' || tipo === 'jefeOjeadores') {
    ojeo = especialidadOjeo(rng, normalizarPais(club.pais));
    ficha.regionEspecialidad = ojeo.regionEspecialidad;
    ficha.paisesConocidos = ojeo.paisesConocidos;
    ficha.enfoque = tipo === 'ojeadorCantera' ? 'juvenil' : tipo === 'jefeOjeadores' ? 'mixto' : rng.weighted({ adulto: 0.5, mixto: 0.25, juvenil: 0.25 });
  }
  if (tipo === 'segundoEntrenador' || tipo === 'entrenadorCantera') { estiloPref = rng.pick(ESTILOS); mentalidadPref = rng.pick(MENTALIDADES); }

  const licencia = cfg.licencia ? (id.licencia || generarLicencia(rng, Q, edad)) : null;
  const anios = eco.aniosContratoStaff(rng);
  const salario = eco.salarioEmpleado({ tipo, calidad, reputacionPersonal, licencia, repClub, pais: club.pais });

  return {
    nombre: persona.nombre, edad, fechaNacimiento: persona.fechaNacimiento, nacionalidad: persona.nacionalidad,
    bandera: persona.bandera, idiomas: persona.idiomas, tipo,
    personalidad: { ...persona.personalidad, etiqueta: persona.personalidad.etiqueta || etiquetaPersonalidad(persona.personalidad) },
    reputacion: reputacionPersonal, licencia, carrera: { exJugador: carrera.exJugador, nivel: carrera.nivel },
    ficha,
    atributos: legacyAtributos(rng, tipo, ficha, { reputacion: reputacionPersonal, experiencia, estiloPref, mentalidadPref, regionEspecialidad: ojeo.regionEspecialidad }),
    estado: 'libre', paisDestino: null, fechaRegreso: null,
    salario,
    finContrato: libre ? new Date(ctx.fechaPartida) : eco.finContrato(ctx.fechaPartida, anios)
  };
}

/** Agente libre: sin club, de un país al azar (ponderado por talento) y de reputación modesta. */
function generarAgenteLibre(ctx, tipo) {
  const { rng } = ctx;
  const pais = rng.weighted(Object.keys(PAISES), (p) => PAISES[p].talento);
  const reputacion = Math.round(clamp(rng.gauss(48, 16), 20, 85));
  return generarEmpleado(ctx, { tipo, club: { pais, reputacion }, libre: true });
}

/** Compatible con tu firma original: calcularSalarioEmpleado(empleado, reputacionClub). Acepta empleados nuevos y antiguos. */
function calcularSalarioEmpleado(empleado, reputacionClub) {
  const { tipo } = empleado;
  let calidad = empleado.ficha && empleado.ficha.calidad;
  if (calidad == null) {
    const a = empleado.atributos || {};
    const m = (...x) => x.reduce((s, v) => s + (v || 0), 0) / x.length;
    calidad = {
      entrenadorPrincipal: m(a.nivelTecnico, a.nivelTactico, a.experiencia), segundoEntrenador: m(a.nivelTecnico, a.nivelTactico, a.experiencia),
      preparadorFisico: a.nivelFisico, preparadorTecnico: a.nivelTecnico, preparadorTactico: a.nivelTactico, preparadorPorteros: a.nivelPortero,
      psicologo: a.nivelPsicologico, medico: m(a.nivelMedico, a.nivelPrevencionLesiones), fisio: m(a.nivelRecuperacion, a.nivelPrevencionLesiones),
      ojeador: a.nivelDeteccion, ojeadorCantera: m(a.nivelDeteccion, a.nivelCantera), entrenadorCantera: m(a.desarrolloJovenes, a.nivelTecnico)
    }[tipo] || 50;
  }
  const reputacionPersonal = empleado.reputacion ?? (empleado.atributos && empleado.atributos.reputacion) ?? 50;
  return eco.salarioEmpleado({ tipo, calidad, reputacionPersonal, licencia: empleado.licencia, repClub: reputacionClub, pais: empleado.nacionalidad });
}

module.exports = { generarEmpleado, generarAgenteLibre, calcularSalarioEmpleado };
