'use strict';
const B = require('../config/staffBalance');
const { clamp } = require('./staffEffectsService');

/** Probabilidad de lesión muscular: propensión, fatiga y staff. */
function probabilidad(jugador, base, fx) {
  const propension = 0.5 + (jugador.lesiones?.propension ?? 45) / 90;
  const energia = jugador.estado.energia;
  const fatiga = energia >= 75 ? 1 : 1 + (75 - energia) / 30; // energía 45 => x2
  return base * propension * fatiga * fx.riesgoLesion;
}

/** Aplica duración (ya reducida por el médico) y parte médico. */
function registrarLesion(jugador, fx, rng, fecha, nombre = null) {
  const tipos = B.lesiones.tipos;
  let tipo = tipos.find((t) => t[0] === nombre);
  if (!tipo) {
    let r = rng() * tipos.reduce((a, t) => a + t[3], 0);
    tipo = tipos.find((t) => (r -= t[3]) < 0) || tipos[0];
  }
  const [n, min, max] = tipo;
  const recuperacion = 1.25 - (jugador.lesiones?.recuperacion ?? 55) / 220; // 55 => 1.0
  const dias = Math.max(1, Math.round((min + rng() * (max - min)) * recuperacion * fx.factorDiasBaja));

  jugador.estado.lesion = nombre || n;
  jugador.estado.diasBaja = dias;
  jugador.estado.diasBajaEstimados = Math.max(1, Math.round(dias * (1 + (rng() * 2 - 1) * fx.errorDiagnostico)));
  jugador.nuevaLesion = { fecha, tipo: jugador.estado.lesion, dias };
}

/** Un día de recuperación. También completa lesiones antiguas que solo tenían el texto. */
function avanzarLesion(jugador, fx, rng, fecha) {
  const e = jugador.estado;
  if (!e.lesion) return;
  if (!e.diasBaja) return registrarLesion(jugador, fx, rng, fecha, e.lesion);
  e.diasBaja -= 1;
  e.diasBajaEstimados = Math.max(e.diasBaja ? 1 : 0, e.diasBajaEstimados - 1);
  if (!e.diasBaja) {
    e.lesion = null;
    e.energia = clamp(Math.min(e.energia, 75)); // vuelve sin ritmo
  }
}

module.exports = { probabilidad, registrarLesion, avanzarLesion };
