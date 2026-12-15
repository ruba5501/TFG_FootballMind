// Efectos del Director Deportivo y del Director Financiero. Sirve igual para tu club y para la CPU.
const Empleado = require('../models/empleado');

const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));
const lerp = (a, b, t) => a + (b - a) * t;

const calidad = e => e?.ficha?.calidad ?? e?.atributos?.experiencia ?? e?.reputacion ?? 50;
/** 0..1: calidad 40 o menos = mínimo del rango; 90 o más = máximo. */
const nivel = valor => clamp((valor - 40) / 50);

function efectosDeportivo(dd) {
    if (!dd) return { hayDirector: false, habilidad: 0, rebajaTraspaso: 0, conviccion: 0 };
    const habilidad = nivel(dd.ficha?.negociacion ?? calidad(dd));
    const pasado = dd.carrera?.exJugador ? ({ elite: 0.4, profesional: 0.15 }[dd.carrera.nivel] || 0) : 0;
    return {
        hayDirector: true,
        habilidad,
        rebajaTraspaso: lerp(0.05, 0.15, habilidad),
        conviccion: clamp(((dd.reputacion ?? 50) - 50) / 40 * 0.8 + pasado)
    };
}

function efectosFinanciero(df) {
    if (!df) return { hayDirector: false, bonusComercial: 0, ahorroMantenimiento: 0 };
    const t = nivel(calidad(df));
    return { hayDirector: true, bonusComercial: lerp(0.03, 0.12, t), ahorroMantenimiento: lerp(0.04, 0.12, t) };
}

/** 0 hasta valoración 75; 1 desde 85. La convicción solo pesa con las estrellas. */
const pesoEstrella = jugador => clamp(((jugador.valoracion || 0) - 75) / 10);

/** Precio inicial del vendedor con la rebaja. Nunca baja del 90 % del valor de mercado. NO usar con cláusulas. */
function precioExigido(precioBase, valorMercado, ef) {
    const suelo = Math.min(precioBase, (valorMercado || 0) * 0.9);
    return Math.round(Math.max(suelo, precioBase * (1 - ef.rebajaTraspaso)));
}

/** Hasta un 25 % menos de prima para estrellas. */
const primaExigida = (primaBase, jugador, ef) =>
    Math.round(primaBase * (1 - 0.25 * ef.conviccion * pesoEstrella(jugador)));

/** Puntos (0..15) a sumar a la disposición del jugador, en escala 0-100. */
const bonusDisposicion = (jugador, ef) => Math.round(15 * ef.conviccion * pesoEstrella(jugador));

/** El mejor empleado en activo de ese tipo en el club. */
async function director(partidaId, clubId, tipo) {
    const lista = await Empleado.find({ partidaId, clubActual: clubId, tipo, estado: { $ne: 'jubilado' } }).lean();
    return lista.sort((a, b) => calidad(b) - calidad(a))[0] || null;
}

const deportivoDe = async (partidaId, clubId) => efectosDeportivo(await director(partidaId, clubId, 'directorDeportivo'));
const financieroDe = async (partidaId, clubId) => efectosFinanciero(await director(partidaId, clubId, 'directorFinanciero'));

module.exports = {
    clamp, lerp, calidad, efectosDeportivo, efectosFinanciero, precioExigido, primaExigida,
    bonusDisposicion, deportivoDe, financieroDe
};
