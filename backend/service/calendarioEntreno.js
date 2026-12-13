const SESIONES = require('../config/sesiones');
const DIA = 86_400_000;
const soloDia = (f) => new Date(Date.UTC(f.getFullYear(), f.getMonth(), f.getDate()));
const clave = (dia) => dia.toISOString().slice(0, 10);
// Semana sin partidos cerca, de domingo a sábado
const SEMANA = ['descanso', 'fisico', 'tecnico', 'fisico', 'tactico', 'tecnico', 'partidillo'];

/** dia y partidos ya normalizados con soloDia. */
function sugerir(dia, partidos) {
  const difs = partidos.map((p) => Math.round((p - dia) / DIA));
  if (difs.includes(0)) return { sesion: 'partido', nota: 'Día de partido' };
  if (difs.includes(-1)) return { sesion: 'recuperacion', nota: 'Día después' };
  if (difs.includes(1)) return { sesion: 'activacion', nota: 'Víspera' };
  if (difs.includes(-2)) return { sesion: 'descanso', nota: '2 días después' };
  if (difs.includes(2)) return { sesion: 'tactico', nota: '2 días antes' };
  return { sesion: SEMANA[dia.getUTCDay()], nota: '' };
}

/** Lo elegido por el entrenador manda, salvo en día de partido. */
function sesionDelDia(dia, partidos, plan) {
  const s = sugerir(dia, partidos);
  const elegida = plan?.dias?.[clave(dia)];
  return s.sesion !== 'partido' && SESIONES[elegida] ? elegida : s.sesion;
}

module.exports = { sugerir, sesionDelDia, soloDia, clave, DIA };
