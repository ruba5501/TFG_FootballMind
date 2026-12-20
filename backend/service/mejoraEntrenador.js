'use strict';
/**
 * Progresión del entrenador del usuario.
 *
 *  - Al cerrar cada temporada se valora el rendimiento frente a lo esperable para el club y se conceden 0-5 puntos.
 *  - Cada punto sube +1 un atributo de la ficha. Cuanto más alto el atributo, más caro: se frena la progresión.
 *
 * Ritmo orientativo: una temporada normal da 2 puntos (≈ 1-2 niveles); un título con un club pequeño, 5.
 * Un entrenador de 490 puntos iniciales necesita decenas de temporadas para acercarse al máximo en todo.
 */
const { ATRIBUTOS, ATTR_MAX, TRASFONDOS, PERSONALIDADES, ETIQUETAS_PERSONALIDAD, calidadDeFicha, derivarPerfil } = require('./entrenadorUsuario');
if (!ETIQUETAS_PERSONALIDAD || !calidadDeFicha || !derivarPerfil) {
  throw new Error('service/entrenadorUsuario.js está desactualizado: debe exportar ETIQUETAS_PERSONALIDAD, calidadDeFicha y derivarPerfil. Sustitúyelo por la última versión.');
}

const REGLAS = {
  maxPuntosTemporada: 5,
  experienciaPorTemporada: 2,
  // coste en puntos de subir un atributo de `desde` hasta `hasta` (+1)
  tramos: [
    { hasta: 59, coste: 1, texto: 'hasta 59' },
    { hasta: 79, coste: 2, texto: '60 - 79' },
    { hasta: ATTR_MAX - 1, coste: 3, texto: `80 - ${ATTR_MAX - 1}` }
  ]
};

/** Coste de subir de `valor` a `valor + 1`; null si ya está al máximo. */
function costeMejora(valor) {
  if (valor >= ATTR_MAX) return null;
  return REGLAS.tramos.find((t) => valor <= t.hasta).coste;
}

/**
 * @param r {posicion, posicionEsperada, campeon?, copa?}  posicion 1 = primero
 * Objetivo cumplido: 2 · superado en 3+ puestos: 3 · rozado (hasta -2): 1 · incumplido: 0. Título de liga +2, copa +1. Máx. 5.
 */
function calcularPuntosTemporada({ posicion, posicionEsperada, campeon = false, copa = false }) {
  const delta = posicionEsperada - posicion; // >0 = mejor de lo esperado
  const base = delta >= 3 ? 3 : delta >= 0 ? 2 : delta >= -2 ? 1 : 0;
  const bonus = (campeon ? 2 : 0) + (copa ? 1 : 0);
  const puntos = Math.min(REGLAS.maxPuntosTemporada, base + bonus);

  const partes = [
    delta >= 3 ? `Objetivo superado con holgura (${posicion}º, se esperaba el ${posicionEsperada}º)`
      : delta >= 0 ? `Objetivo cumplido (${posicion}º, se esperaba el ${posicionEsperada}º)`
      : delta >= -2 ? `Objetivo rozado (${posicion}º, se esperaba el ${posicionEsperada}º)`
      : `Objetivo incumplido (${posicion}º, se esperaba el ${posicionEsperada}º)`
  ];
  if (campeon) partes.push('campeón de liga');
  if (copa) partes.push('campeón de copa');
  return { puntos, motivo: partes.join(' · ') };
}

/** Pasa cada temporada una sola vez por `anio` (operación atómica: si se llama dos veces no duplica). */
async function otorgarPuntosTemporada({ models: { Empleado }, partidaId, clubId, anio, resultado }) {
  if (!resultado) return { omitido: 'sin resultado de temporada' };
  const e = await Empleado.findOne({ partidaId, clubActual: clubId, tipo: 'entrenadorPrincipal' }).lean();
  if (!e) return { omitido: 'sin entrenador' };
  if (!e.ficha || e.ficha.tactica == null) return { omitido: 'entrenador del sistema antiguo' };

  const { puntos, motivo } = calcularPuntosTemporada(resultado);
  const exp = Math.min(98, (e.ficha.experiencia || 0) + REGLAS.experienciaPorTemporada);

  const r = await Empleado.updateOne(
    { _id: e._id, 'historialMejoras.anio': { $ne: anio } },
    {
      $inc: { puntosMejora: puntos },
      $set: { 'ficha.experiencia': exp, 'atributos.experiencia': exp },
      $push: {
        historialMejoras: {
          anio, puntos, motivo, posicion: resultado.posicion, posicionEsperada: resultado.posicionEsperada,
          campeon: !!resultado.campeon, fecha: new Date()
        }
      }
    }
  );
  if (!r.modifiedCount) return { omitido: 'temporada ya valorada' };
  return { puntos, motivo };
}

/** Gasta puntos para subir +1 un atributo. Atómico: solo se aplica si siguen existiendo los puntos y el valor no ha cambiado. */
async function mejorarAtributo({ models: { Empleado }, partidaId, clubId, atributo }) {
  if (!ATRIBUTOS.some((a) => a.key === atributo)) return { error: 'Atributo no válido.' };
  const e = await Empleado.findOne({ partidaId, clubActual: clubId, tipo: 'entrenadorPrincipal' }).lean();
  if (!e || !e.ficha || e.ficha[atributo] == null) return { error: 'No se encontró tu entrenador.' };

  const actual = e.ficha[atributo];
  const coste = costeMejora(actual);
  if (coste == null) return { error: 'Ese atributo ya está al máximo.' };
  if ((e.puntosMejora || 0) < coste) return { error: `Necesitas ${coste} punto${coste > 1 ? 's' : ''} para mejorar este atributo.` };

  const nueva = { ...e.ficha, [atributo]: actual + 1 };
  const perfil = derivarPerfil(nueva);
  const $set = {
    [`ficha.${atributo}`]: actual + 1,
    'ficha.calidad': calidadDeFicha(nueva),
    'ficha.perfil': perfil.id,
    'ficha.etiqueta': perfil.nombre,
    // espejo legacy (mismo mapeo que construirEntrenadorUsuario)
    'atributos.nivelTactico': nueva.tactica,
    'atributos.nivelTecnico': Math.round((nueva.tactica + nueva.desarrolloJovenes) / 2),
    'atributos.motivacion': nueva.motivacion,
    'atributos.desarrolloJovenes': nueva.desarrolloJovenes,
    'atributos.nivelCantera': nueva.desarrolloJovenes
  };
  const r = await Empleado.updateOne(
    { _id: e._id, puntosMejora: { $gte: coste }, [`ficha.${atributo}`]: actual },
    { $inc: { puntosMejora: -coste }, $set }
  );
  if (!r.modifiedCount) return { error: 'No se pudo aplicar la mejora. Inténtalo de nuevo.' };
  return { ok: true, atributo, nuevoValor: actual + 1, coste, restantes: (e.puntosMejora || 0) - coste };
}

/** Datos ya masticados para la vista /entrenador. */
function armarVista(e) {
  const f = e.ficha || {};
  const puntos = e.puntosMejora || 0;
  const nuevoSistema = f.tactica != null;
  return {
    nuevoSistema,
    puntos,
    reglas: REGLAS,
    trasfondo: TRASFONDOS[f.trasfondo] || null,
    personalidad: e.personalidad || null,
    etiquetasPersonalidad: ETIQUETAS_PERSONALIDAD,
    arquetipo: Object.values(PERSONALIDADES).find((p) => p.nombre === (e.personalidad || {}).etiqueta) || null,
    atributos: nuevoSistema
      ? ATRIBUTOS.map((a) => {
          const valor = f[a.key];
          const coste = costeMejora(valor);
          return { ...a, valor, coste, maximo: coste == null, puedeSubir: coste != null && puntos >= coste };
        })
      : [],
    historial: [...(e.historialMejoras || [])].sort((x, y) => y.anio - x.anio)
  };
}

module.exports = { REGLAS, costeMejora, calcularPuntosTemporada, otorgarPuntosTemporada, mejorarAtributo, armarVista };