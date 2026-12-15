// FASE 1: club contra club. Funciones puras sobre el contexto (no escriben en BD).
const C = require('./config');
const { ventana, mesesHasta } = require('./calendario');
const { valorDeMercado } = require('./valoracion');
const { estatus, lineaDe, nivelEsperado } = require('./plantilla');
const { precioExigido } = require('../staff');
const { redondear, str } = require('./utils');

const valorActual = (ctx, j) => valorDeMercado(j, { fecha: ctx.fecha, repLiga: ctx.repLiga(ctx.propietario(j)) });

/** Precio que el vendedor exige a ESE comprador. competidores = nº de otras ofertas vivas. */
function precioPedido(ctx, j, compradorId, competidores = 0) {
    const vendedor = ctx.clubes.get(str(ctx.propietario(j)));
    const plantilla = ctx.plantilla(vendedor._id);
    const rol = estatus(j, plantilla);
    const valor = valorActual(ctx, j);
    let p = valor;

    // Necesidad deportiva
    p *= j.mercado?.transferible ? 0.85 : C.FACTOR_ESTATUS[rol];
    const linea = lineaDe(j);
    if (linea && ctx.cubreLinea(vendedor._id, linea) <= C.LINEAS[linea][1]) p *= 1.2;
    if (j.estado?.satisfaccion < 40) p *= 0.85;

    // Rivalidad histórica
    p *= 1 + 0.25 * ctx.rivalidad(vendedor._id, compradorId);

    // Economía y perfil del club
    if ((vendedor.deuda || 0) > Math.max(1, vendedor.presupuestoTraspasos) * 2) p *= 0.85;
    if (['cantera', 'jovenes_promesas'].includes(vendedor.filosofiaFichajes)) p *= 0.95;
    const diferencia = (ctx.clubes.get(str(compradorId))?.reputacion || 45) - (vendedor.reputacion || 45);
    p *= diferencia > 20 ? 1.1 : diferencia < -15 ? 1.15 : 1;

    // Mercado
    const v = ventana(ctx.fecha);
    if (v) p *= v.inflacion;
    p *= 1 + Math.min(0.25, 0.08 * competidores);

    // Director Deportivo del comprador. Va antes de la cláusula, que nunca se rebaja
    p = precioExigido(p, valor, ctx.direccion(compradorId));

    const clausula = j.mercado?.clausulaRescision || 0;
    if (clausula > 0) p = Math.min(p, clausula);
    return redondear(p);
}

/** Convierte una oferta con plazos/variables/porcentajes en "euros de hoy" para el vendedor. */
function valorEfectivo(ctx, j, oferta) {
    const total = oferta.ofertaTraspaso || 0;
    const variables = (oferta.variables || []).reduce((s, x) => s + x.importe, 0);
    const pctFutura = (oferta.porcentajeFuturaVenta || 0) / 100;
    let v = total * C.DESCUENTO_PLAZOS[(oferta.cuotas || 1) - 1] + variables * 0.5;
    v += pctFutura * valorActual(ctx, j) * (j.edad <= 23 ? 0.7 : 0.35);
    if (oferta.precioRecompra > 0) v += total * 0.05; // opción de recuperarlo
    return v;
}

const clausulaPagada = (j, o) => {
    const c = j.mercado?.clausulaRescision || 0;
    return c > 0 && o.ofertaTraspaso >= c && (o.cuotas || 1) === 1;
};

/** => { decision: 'aceptar'|'contraoferta'|'rechazar', contraoferta?, futuraVenta?, motivo } */
function evaluarTraspaso(ctx, j, oferta, competidores = 0) {
    if (clausulaPagada(j, oferta)) return { decision: 'aceptar', motivo: 'Cláusula de rescisión abonada' };

    const vendedorId = ctx.propietario(j);
    const plantilla = ctx.plantilla(vendedorId);
    const rol = estatus(j, plantilla);
    if (ctx.rivalidad(vendedorId, oferta.clubEmisor) >= 3 && ['clave', 'importante'].includes(rol)) {
        return { decision: 'rechazar', motivo: 'No se vende a un rival histórico' };
    }
    if (plantilla.length <= C.PLANTILLA.minima && !j.mercado?.transferible) {
        return { decision: 'rechazar', motivo: 'Plantilla demasiado corta' };
    }

    const pedido = precioPedido(ctx, j, oferta.clubEmisor, competidores);
    const ratio = valorEfectivo(ctx, j, oferta) / pedido;
    if (ratio >= 0.98) return { decision: 'aceptar', motivo: 'Oferta satisfactoria' };

    if (ratio >= 0.65 && (oferta.rondas || 0) < C.RONDAS_MAX) {
        // A las promesas que se marchan se les reserva un % de la futura venta
        const futuraVenta = j.edad <= 22 ? Math.max(oferta.porcentajeFuturaVenta || 0, 15) : (oferta.porcentajeFuturaVenta || 0);
        const prueba = { ...oferta, ofertaTraspaso: pedido, porcentajeFuturaVenta: futuraVenta };
        const exceso = valorEfectivo(ctx, j, prueba) - pedido;
        return { decision: 'contraoferta', contraoferta: redondear(Math.max(pedido - exceso, oferta.ofertaTraspaso)), futuraVenta, motivo: 'Oferta insuficiente' };
    }
    return { decision: 'rechazar', motivo: 'Oferta muy lejos de la valoración' };
}

/** Cesión: protege titulares, exige minutos y reparto de ficha. */
function evaluarCesion(ctx, j, oferta) {
    const vendedorId = ctx.propietario(j);
    const rol = estatus(j, ctx.plantilla(vendedorId));
    const pct = oferta.porcentajeSueldo ?? 100;
    const no = motivo => ({ decision: 'rechazar', motivo });

    if (!j.mercado?.cedible && ['clave', 'importante'].includes(rol)) return no('Es una pieza importante');
    if (ctx.rivalidad(vendedorId, oferta.clubEmisor) >= 2) return no('No se cede a un rival');
    if (mesesHasta(ctx.fecha, j.finContrato) < 12) return no('Termina contrato pronto');
    if (!j.mercado?.cedible && ctx.plantilla(vendedorId).length <= C.PLANTILLA.minima) return no('Plantilla demasiado corta');
    const destino = ctx.clubes.get(str(oferta.clubEmisor));
    if (j.edad <= 23 && j.valoracion < nivelEsperado(destino) - 10) return no('Allí no tendría minutos');

    const minimo = j.mercado?.cedible ? 40 : rol === 'suplente' ? 80 : 60;
    if (pct < minimo) return { decision: 'contraoferta', contraoferta: minimo, motivo: `Debe pagar al menos el ${minimo}% de la ficha` };
    const opcionMinima = redondear(valorActual(ctx, j) * 1.1);
    if (oferta.clausulaCompra > 0 && oferta.clausulaCompra < opcionMinima) {
        return { decision: 'contraoferta', campo: 'clausulaCompra', contraoferta: opcionMinima, motivo: 'Queremos una opción de compra más alta' };
    }
    return { decision: 'aceptar', motivo: 'Cesión aceptada' };
}

module.exports = { valorActual, precioPedido, valorEfectivo, evaluarTraspaso, evaluarCesion, clausulaPagada };
