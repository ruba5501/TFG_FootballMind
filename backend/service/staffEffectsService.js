'use strict';
/** Cálculo puro (sin base de datos): empleados de un club -> multiplicadores y efectos. */
const B = require('../config/staffBalance');

// Respaldo para empleados antiguos sin `ficha`
const LEGACY = {
  preparadorFisico: 'nivelFisico', preparadorTecnico: 'nivelTecnico', preparadorTactico: 'nivelTactico',
  preparadorPorteros: 'nivelPortero', psicologo: 'nivelPsicologico', medico: 'nivelMedico',
  fisio: 'nivelRecuperacion', segundoEntrenador: 'nivelTactico'
};

const clamp = (v, min = 0, max = 100) => Math.min(max, Math.max(min, v));
const norm = (s) => String(s || '').trim().toLowerCase();

/** Atributo en 0..1. Busca en ficha.x, ficha.atributos.x, ficha.calidad y por último el legacy. */
function atributo(emp, nombre) {
  const v = [emp.ficha?.[nombre], emp.ficha?.atributos?.[nombre], emp.ficha?.calidad,
    emp.atributos?.[LEGACY[emp.tipo]]].find((x) => Number(x) > 0);
  return clamp(Number(v ?? 40)) / 100;
}

/** Calidad de un grupo del mismo rol: pesa más el mejor. 0 si no hay nadie. */
function calidad(lista, nombre) {
  if (!lista.length) return 0;
  const qs = lista.map((e) => atributo(e, nombre));
  return 0.7 * Math.max(...qs) + 0.3 * (qs.reduce((a, b) => a + b, 0) / qs.length);
}

/** 1 = sin sobrecarga; baja suavemente hasta B.cargaMinima. */
function factorCarga(rol, nJugadores, nStaff) {
  if (!nStaff) return 1;
  const exceso = nJugadores / nStaff / B.ratioIdeal[rol] - 1;
  return exceso <= 0 ? 1 : Math.max(B.cargaMinima, 1 - 0.5 * exceso);
}

const estiloDe = (e) => e?.ficha?.estiloPreferido ?? e?.atributos?.estiloJuego ?? null;
const mentalidadDe = (e) => e?.ficha?.mentalidad ?? e?.atributos?.mentalidad ?? null;

/**
 * @param empleados     staff activo del club
 * @param jugadores     plantilla (primer equipo)
 * @param referencia    { estiloJuego, mentalidad } del plan del club (si no, del entrenador principal)
 */
function calcularEfectos(empleados = [], jugadores = [], referencia = {}) {
  const por = {};
  for (const e of empleados) (por[e.tipo] ||= []).push(e);
  const de = (rol) => por[rol] || [];

  const nPorteros = jugadores.filter((j) => j.posicionPrincipal === 'POR').length;
  const carga = (rol) => factorCarga(rol, rol === 'preparadorPorteros' ? nPorteros : jugadores.length, de(rol).length);
  const multXP = (rol, attr) => (de(rol).length
    ? B.xp.sinStaff + B.xp.bonusMax * calidad(de(rol), attr) * carga(rol)
    : B.xp.sinStaff);

  const pf = de('preparadorFisico');
  const fisio = de('fisio');
  const medico = de('medico');
  const psico = de('psicologo');

  const principal = de('entrenadorPrincipal')[0];
  const estilo = referencia.estiloJuego || estiloDe(principal);
  const mentalidad = referencia.mentalidad || mentalidadDe(principal);
  const segundo = de('segundoEntrenador')[0];
  let afinidad = 0; // 0, 0.5 (coincide una cosa) o 1 (coinciden las dos)
  if (segundo) {
    if (estilo && norm(estiloDe(segundo)) === norm(estilo)) afinidad += 0.5;
    if (mentalidad && norm(mentalidadDe(segundo)) === norm(mentalidad)) afinidad += 0.5;
  }

  const qFisio = calidad(fisio, 'recuperacion') * carga('fisio');
  const L = B.lesiones;

  return {
    xp: {
      fisico: multXP('preparadorFisico', 'cargaEntrenamiento'),
      tecnico: multXP('preparadorTecnico', 'tecnicaIndividual'),
      tactico: multXP('preparadorTactico', 'planificacionTactica'),
      portero: multXP('preparadorPorteros', 'tecnicaPorteros')
    },
    aprendizajeTactico:
      (1 + B.tactica.bonusPreparador * calidad(de('preparadorTactico'), 'planificacionTactica') * carga('preparadorTactico')) *
      (1 + B.tactica.bonusSegundo * afinidad * (segundo ? atributo(segundo, 'apoyoTactico') : 0)),
    recuperacionEnergia: 1 + B.energia.bonusFisio * qFisio + B.energia.bonusNutricion * calidad(pf, 'nutricion'),
    fatigaEntreno: 1 - 0.25 * calidad(pf, 'periodizacion') * carga('preparadorFisico'),
    riesgoLesion:
      (1 - L.reduccionFisio * calidad(fisio, 'prevencionLesiones') * carga('fisio')) *
      (1 - L.reduccionPreparador * calidad(pf, 'prevencionLesiones') * carga('preparadorFisico')) *
      (1 - L.reduccionMedico * calidad(medico, 'prevencionLesiones')),
    deteccionFatiga: calidad(fisio, 'gestionFatiga') * carga('fisio'),
    factorDiasBaja: 1 - L.reduccionBajaMedico * calidad(medico, 'rehabilitacion'),
    errorDiagnostico: L.errorDiagnostico * (1 - calidad(medico, 'diagnostico')),
    moral: {
      factorCaida: 1 - B.moral.amortiguacionPsicologo * calidad(psico, 'gestionMoral'),
      recuperacion: B.moral.recuperacionSemanal + B.moral.bonusRecuperacionPsicologo * calidad(psico, 'gestionMoral'),
      conflictos: calidad(psico, 'resolucionConflictos'),
      presion: calidad(psico, 'manejoPresion') // reservado para el motor de partidos
    },
    psicologo: calidad(psico, 'gestionMoral'),
    idiomasStaff: new Set(empleados.flatMap((e) => (e.idiomas || []).map(norm))),
    temperamentales: empleados.filter((e) => (e.personalidad?.temperamento ?? 50) > B.moral.roce.umbralTemperamento)
  };
}

/** Idioma del club: el declarado; si no existe, el más hablado en la plantilla. */
function idiomaDelClub(club, jugadores) {
  const declarado = club?.idioma || club?.idiomas?.[0];
  if (declarado) return declarado;
  const n = new Map();
  for (const j of jugadores) for (const i of j.idiomas || []) n.set(i, (n.get(i) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

module.exports = { calcularEfectos, idiomaDelClub, factorCarga, atributo, clamp, norm };
