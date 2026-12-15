// FASE 2: club contra jugador.
const C = require('./config');
const { sueldoDemandado } = require('./valoracion');
const { rolNatural } = require('./plantilla');
const { primaExigida, bonusDisposicion } = require('../staff');
const { clamp, redondear, str, azar } = require('./utils');

const aniosIdeales = edad => (edad <= 23 ? 5 : edad <= 28 ? 4 : edad <= 31 ? 3 : edad <= 33 ? 2 : 1);

/**
 * Puntúa de 0 a 100 una propuesta { clubEmisor, ofertaSueldo, ofertaAnios, PrimaContrato, rolPrometido }.
 * ruido = false para evaluaciones deterministas (previsualización).
 */
function evaluarContrato(ctx, j, prop, { ruido = true, renovacion = false, cesion = false } = {}) {
    const destino = ctx.clubes.get(str(prop.clubEmisor));
    const actual = j.clubActual ? ctx.clubes.get(str(j.clubActual)) : null;
    const demanda = renovacion
        ? redondear(sueldoDemandado(j, ctx.repLiga(destino._id)))
        : sueldoDemandado(j, ctx.repLiga(destino._id));
    const anios = prop.ofertaAnios || aniosIdeales(j.edad);
    const sueldo = cesion ? (j.salario || demanda) : (prop.ofertaSueldo || 0);
    const esperado = rolNatural(j, ctx.plantilla(destino._id));
    const rol = prop.rolPrometido || esperado;
    const ambicion = (j.ambicion ?? 50) / 50;

    // Director Deportivo: solo al fichar, no en renovaciones
    const ef = ctx.direccion(renovacion ? null : destino._id);
    const primaBase = demanda * 0.25;
    const primaPedida = primaExigida(primaBase, j, ef);

    // Dinero (prima prorrateada). La prima que el director consigue ahorrar cuenta como cobrada
    const ratio = (sueldo + ((prop.PrimaContrato || 0) + primaBase - primaPedida) / anios) / Math.max(1, demanda);
    let nota = 50 + clamp((ratio - 1) * 60, -30, 25) * (2 - ambicion * 0.5);

    // Proyecto deportivo
    if (actual && !renovacion) {
        nota += clamp(((destino.reputacion || 45) - (actual.reputacion || 45)) * 0.6, -25, 20) * ambicion;
        nota += (ctx.nivelContinental(destino) - ctx.nivelContinental(actual)) * 10 * ambicion;
        nota -= ctx.rivalidad(destino._id, actual._id) * 8;
    } else if (renovacion) {
        nota += ((j.estado?.satisfaccion ?? 100) - 70) * 0.3;
    } else {
        nota += 8; // un agente libre quiere equipo
    }

    // Rol: lo que le prometen frente a lo que cree merecer
    const merecido = j.edad <= 21 ? Math.min(C.RANGO_ROL[esperado], 2) : C.RANGO_ROL[esperado];
    nota += clamp((C.RANGO_ROL[rol] - merecido) * 7, -22, 12);
    if (cesion && C.RANGO_ROL[esperado] >= 2) nota += 12;

    // Duración
    if (!cesion) nota -= Math.abs(anios - aniosIdeales(j.edad)) * 3;
    if (j.estado?.satisfaccion < 50 && !renovacion) nota += 10;
    nota += bonusDisposicion(j, ef);
    if (ruido) nota += azar(-4, 4);

    const sueldoInsuficiente = !cesion && ratio < 0.8;
    return {
        puntuacion: Math.round(clamp(nota, 0, 100)),
        acepta: !sueldoInsuficiente && nota >= C.UMBRAL_JUGADOR,
        exigencias: {
            contraofertaSueldo: redondear(demanda * (ratio < 1 ? 1.05 : 1.1)),
            contraofertaAños: aniosIdeales(j.edad),
            contraofertaRol: C.RANGO_ROL[rol] < merecido ? esperado : rol,
            contraofertaPrima: redondear(primaPedida)
        }
    };
}

module.exports = { evaluarContrato, aniosIdeales };
