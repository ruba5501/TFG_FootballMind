'use strict';
/**
 * Reglas y utilidades de tiempo. TODO el motor trabaja con instantes UTC (ms):
 * el descanso se mide con aritmética de instantes, inmune al cambio de hora.
 * Las "horas de juego" de las plantillas de slots son horas UTC de referencia;
 * la capa de presentación las convierte a la zona horaria deseada.
 */
const H = 3600e3;
const DIA = 24 * H;

const REGLAS = Object.freeze({
    descansoHoras: 72,          // mínimo estricto entre INICIOS de partido
    descansoExtremoHoras: 48,   // solo excepcional; el partido queda marcado
    ventana: { inicio: { mes: 7, dia: 14 }, fin: { mes: 4, dia: 31 } }, // meses 0-based: 14-ago .. 31-may
    // Parón navideño: última semana de diciembre (24-dic .. 31-dic, ambos inclusive). Mes 0-based.
    navidad: { mes: 11, dia1: 24, dia2: 31 }
});

function ventanaTemporada(anioInicio) {
    return {
        inicio: new Date(Date.UTC(anioInicio, REGLAS.ventana.inicio.mes, REGLAS.ventana.inicio.dia)),
        fin: new Date(Date.UTC(anioInicio + 1, REGLAS.ventana.fin.mes, REGLAS.ventana.fin.dia, 23, 59, 59))
    };
}

/** Parones de selecciones (plantilla aproximada y editable). Rango inclusivo. */
function ventanasFIFA(anioInicio, plantilla = PLANTILLA_FIFA) {
    return plantilla.map(v => ({
        tipo: 'FIFA',
        desde: new Date(Date.UTC(anioInicio + v.anio, v.mes, v.dia1)),
        hasta: new Date(Date.UTC(anioInicio + v.anio, v.mes, v.dia2, 23, 59, 59))
    }));
}
const PLANTILLA_FIFA = [
    { anio: 0, mes: 8,  dia1: 1,  dia2: 9  },   // sept
    { anio: 0, mes: 9,  dia1: 5,  dia2: 13 },   // oct
    { anio: 0, mes: 10, dia1: 9,  dia2: 17 },   // nov
    { anio: 1, mes: 2,  dia1: 22, dia2: 30 }    // marzo
];

/**
 * Parón navideño: bloqueo de la última semana de diciembre (24-31 dic, UTC, inclusive).
 * Se devuelve como lista para componerse igual que ventanasFIFA. Aplica a TODA competición:
 * al registrarse como bloqueo en la LineaTemporal, lo respetan ligas, copas, continentales
 * y el gestor de aplazamientos (todos consultan tl.enBloqueo).
 * El año es el de INICIO de temporada (diciembre cae siempre en el primer año natural).
 */
function ventanasNavidad(anioInicio, cfg = REGLAS.navidad) {
    return [{
        tipo: 'NAVIDAD',
        desde: new Date(Date.UTC(anioInicio, cfg.mes, cfg.dia1)),
        hasta: new Date(Date.UTC(anioInicio, cfg.mes, cfg.dia2, 23, 59, 59))
    }];
}

const sumarDias = (d, n) => new Date(+d + n * DIA);
const inicioDia = (ms) => Math.floor(ms / DIA) * DIA;
const diaSemana = (ms) => new Date(ms).getUTCDay(); // 0=dom .. 6=sáb

module.exports = { H, DIA, REGLAS, ventanaTemporada, ventanasFIFA, ventanasNavidad, PLANTILLA_FIFA, sumarDias, inicioDia, diaSemana };
