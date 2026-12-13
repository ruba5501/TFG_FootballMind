'use strict';
/**
 * ÚNICO punto que depende de tu modelo Partido y de tu simulador. Revísalo.
 * Supuestos: el resultado está en golesLocal / golesVisitante y no se guardan las alineaciones.
 */
function resultado(partido, clubId) {
  const { golesLocal: l, golesVisitante: v } = partido;
  if (l == null || v == null) return null;
  const dif = String(partido.equipoLocal) === String(clubId) ? l - v : v - l;
  return dif > 0 ? 'victoria' : dif < 0 ? 'derrota' : 'empate';
}

/** Devuelve [{ jugador, minutos }]. Sustitúyelo por la alineación real cuando la guardes. */
function participantes(partido, clubId, plantilla) {
  const nota = (j) => (j.valoracion || 0) * (0.5 + j.estado.energia / 200); // rota a los cansados
  const sanos = plantilla.filter((j) => !j.estado.lesion).sort((a, b) => nota(b) - nota(a));
  const portero = sanos.find((j) => j.posicionPrincipal === 'POR');
  const campo = sanos.filter((j) => j.posicionPrincipal !== 'POR');
  return [
    ...(portero ? [{ jugador: portero, minutos: 90 }] : []),
    ...campo.slice(0, 10).map((jugador) => ({ jugador, minutos: 80 })),
    ...campo.slice(10, 13).map((jugador) => ({ jugador, minutos: 20 }))
  ];
}

module.exports = { resultado, participantes };
