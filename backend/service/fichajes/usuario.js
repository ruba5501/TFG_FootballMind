// Acciones del usuario, para llamar desde tus controladores/rutas.
const C = require('./config');
const Negociacion = require('../../models/negociacion');
const { crearContexto } = require('./contexto');
const { ventana, mesesHasta } = require('./calendario');
const { precioPedido, clausulaPagada, evaluarTraspaso, evaluarCesion, valorActual } = require('./traspaso');
const { evaluarContrato } = require('./contrato');
const { sueldoDemandado } = require('./valoracion');
const { pasarAJugador, guardar, modalidadPara, responderContraofertasUsuario } = require('./negociaciones');
const { ejecutar, cerrar, resolverCesion, actualizar, ajustarSueldos } = require('./ejecucion');
const Club = require('../../models/club');
const { str, sumarDias, redondear } = require('./utils');

const fallo = mensaje => { const e = new Error(mensaje); e.esReglaDeMercado = true; throw e; };

/** Importes y plazos válidos; evita ofertas negativas que "ingresarían" dinero. */
function validarNumeros(o) {
    for (const k of ['ofertaTraspaso', 'ofertaSueldo', 'PrimaContrato', 'clausulaCompra', 'precioRecompra', 'clausulaRescision', 'porcentajeSueldo', 'porcentajeFuturaVenta']) {
        if (o[k] != null && !(Number.isFinite(o[k]) && o[k] >= 0)) fallo(`Valor no válido en ${k}`);
    }
    if (o.porcentajeSueldo > 100 || o.porcentajeFuturaVenta > 50) fallo('Porcentaje fuera de rango');
    if (o.cuotas != null && ![1, 2, 3, 4].includes(o.cuotas)) fallo('Los plazos van de 1 a 4');
    if (o.ofertaAnios != null && ![1, 2, 3, 4, 5].includes(o.ofertaAnios)) fallo('El contrato va de 1 a 5 años');
    if (o.rolPrometido && !(o.rolPrometido in C.RANGO_ROL)) fallo('Rol no válido');
    if ((o.variables || []).some(v => !(v.importe >= 0 && v.umbral > 0))) fallo('Variables no válidas');
}

const sumaVariables = v => (v || []).reduce((t, x) => t + x.importe, 0);
const filtrar = (o, claves) => Object.fromEntries(claves.filter(k => o[k] !== undefined).map(k => [k, o[k]]));

async function cargar(partidaId, fecha, clubUsuarioId, negId) {
    const ctx = await crearContexto(str(partidaId), new Date(fecha), clubUsuarioId);
    if (!negId) return { ctx };
    const neg = ctx.negs.find(n => str(n._id) === str(negId));
    if (!neg) fallo('La negociación no existe o ya está cerrada');
    return { ctx, neg, j: ctx.jugadores.get(str(neg.objetivoId)) };
}

/** Información orientativa para la ficha del jugador. */
async function consultar(partidaId, clubUsuarioId, jugadorId, fecha) {
    const { ctx } = await cargar(partidaId, fecha, clubUsuarioId);
    const j = ctx.jugadores.get(str(jugadorId));
    if (!j) fallo('Jugador no encontrado');
    const modalidad = modalidadPara(ctx, j, clubUsuarioId);
    return {
        modalidad,
        precioOrientativo: modalidad === 'traspaso' ? precioPedido(ctx, j, str(clubUsuarioId)) : 0,
        sueldoOrientativo: sueldoDemandado(j, ctx.repLiga(clubUsuarioId)),
        ventanaAbierta: !!ventana(ctx.fecha),
        finances: ctx.finanzas(clubUsuarioId)
    };
}

/** Fase 1. condiciones: { tipoOferta?, ofertaTraspaso, cuotas, variables, porcentajeFuturaVenta, porcentajeSueldo, clausulaCompra, compraObligatoria, precioRecompra } */
async function enviarOferta(partidaId, clubUsuarioId, jugadorId, condiciones, fecha) {
    validarNumeros(condiciones);
    const { ctx } = await cargar(partidaId, fecha, clubUsuarioId);
    const j = ctx.jugadores.get(str(jugadorId));
    if (!j) fallo('Jugador no encontrado');
    let tipoOferta = modalidadPara(ctx, j, clubUsuarioId);
    if (!tipoOferta) fallo('Ese jugador no se puede fichar ahora (cedido o ya es tuyo)');
    if (condiciones.tipoOferta === 'cesion' && tipoOferta === 'traspaso') tipoOferta = 'cesion';
    if (ctx.negs.some(n => !n.finalizada && str(n.objetivoId) === str(j._id) && n.estadoTraspaso === 'acordado')) fallo('El jugador ya tiene un acuerdo firmado');

    if (ctx.negs.some(n => !n.finalizada && str(n.objetivoId) === str(j._id) && str(n.clubEmisor) === str(clubUsuarioId))) fallo('Ya tienes una oferta abierta por este jugador');
    const datos = filtrar(condiciones, ['ofertaTraspaso', 'cuotas', 'variables', 'porcentajeFuturaVenta', 'porcentajeSueldo', 'clausulaCompra', 'compraObligatoria', 'precioRecompra']);
    if (tipoOferta === 'traspaso') {
        if (!(datos.ofertaTraspaso > 0)) fallo('Indica un importe');
        if (datos.ofertaTraspaso + sumaVariables(datos.variables) > ctx.finanzas(clubUsuarioId).caja) fallo('No hay presupuesto suficiente');
    } else {
        datos.ofertaTraspaso = datos.porcentajeSueldo ?? 100;
    }

    const doc = await Negociacion.create({
        ...datos, partidaId: str(partidaId), objetivoId: j._id, tipoObjetivo: 'Jugador', tipoOferta,
        clubEmisor: str(clubUsuarioId), clubReceptor: j.clubActual || undefined,
        fechaCreacion: ctx.fecha, ultimaModificacion: ctx.fecha, fechaRespuesta: sumarDias(ctx.fecha, 1), leidaPorUsuario: true
    });
    const neg = doc.toObject();
    ctx.negs.push(neg);
    // Libres, precontratos y cláusulas van directos al jugador
    if (['libre', 'precontrato'].includes(tipoOferta) || (tipoOferta === 'traspaso' && clausulaPagada(j, neg))) {
        await pasarAJugador(ctx, neg, j);
    }
    return neg;
}

/** El usuario compra: mejora su oferta tras una contraoferta (o la acepta enviando ese importe). */
async function mejorarOferta(partidaId, clubUsuarioId, negId, condiciones, fecha) {
    validarNumeros(condiciones);
    const { ctx, neg } = await cargar(partidaId, fecha, clubUsuarioId, negId);
    if (str(neg.clubEmisor) !== str(clubUsuarioId) || neg.estadoTraspaso !== 'negociando') fallo('No es tu turno');
    const datos = filtrar(condiciones, ['ofertaTraspaso', 'cuotas', 'variables', 'porcentajeFuturaVenta', 'porcentajeSueldo', 'clausulaCompra']);
    const total = datos.ofertaTraspaso ?? neg.ofertaTraspaso;
    if (neg.tipoOferta === 'traspaso' && total + sumaVariables(datos.variables ?? neg.variables) > ctx.finanzas(clubUsuarioId, neg._id).caja) fallo('No hay presupuesto suficiente');
    await guardar(ctx, neg, { ...datos, contraofertaTraspaso: null, fechaRespuesta: sumarDias(ctx.fecha, 1) });
    return neg;
}

/** Fase 2. contrato: { ofertaSueldo, ofertaAnios, PrimaContrato, rolPrometido, clausulaRescision } */
async function proponerContrato(partidaId, clubUsuarioId, negId, contrato, fecha) {
    validarNumeros(contrato);
    const { ctx, neg } = await cargar(partidaId, fecha, clubUsuarioId, negId);
    if (str(neg.clubEmisor) !== str(clubUsuarioId) || neg.estadoTraspaso !== 'aceptado') fallo('Primero hay que cerrar el acuerdo entre clubes');
    const datos = filtrar(contrato, ['ofertaSueldo', 'ofertaAnios', 'PrimaContrato', 'rolPrometido', 'clausulaRescision']);
    if (neg.tipoOferta !== 'cesion') {
        if (!(datos.ofertaSueldo > 0)) fallo('Indica un sueldo');
        if (datos.ofertaSueldo > ctx.finanzas(clubUsuarioId, neg._id).margenSalarial) fallo('Supera tu límite salarial');
    }
    await guardar(ctx, neg, { ...datos, estadoTraspaso: 'esperando_jugador', fechaDecisionJugador: sumarDias(ctx.fecha, 2) });
    return neg;
}

/** El usuario vende. accion: 'aceptar' | 'rechazar' | 'contraoferta' (importe = precio o % de ficha). */
async function responderOferta(partidaId, clubUsuarioId, negId, accion, fecha, { importe, porcentajeFuturaVenta, precioRecompra, clausulaCompra } = {}) {
    const { ctx, neg, j } = await cargar(partidaId, fecha, clubUsuarioId, negId);
    if (str(neg.clubReceptor) !== str(clubUsuarioId) || neg.estadoTraspaso !== 'negociando') fallo('Esta oferta no espera tu respuesta');
    if (accion === 'rechazar') {
        if (clausulaPagada(j, neg)) fallo('Han pagado la cláusula: no puedes rechazar');
        await cerrar(ctx, neg, 'rechazado', 'Rechazada por el vendedor');
    } else if (accion === 'aceptar') {
        await pasarAJugador(ctx, neg, j);
    } else if (accion === 'contraoferta') {
        validarNumeros({ ofertaTraspaso: importe, porcentajeFuturaVenta, precioRecompra, clausulaCompra });
        if (!(importe > 0)) fallo('Indica un importe');
        await guardar(ctx, neg, { contraofertaTraspaso: importe, tuContraofertaFuturaVenta: porcentajeFuturaVenta ?? null, tuContraofertaRecompra: precioRecompra ?? null, tuContraofertaClausulaCompra: clausulaCompra ?? null });
    } else fallo('Acción desconocida');
    return neg;
}

/** Ejerce la opción de compra de un jugador que tienes cedido. */
async function ejercerOpcionCompra(partidaId, clubUsuarioId, jugadorId, fecha) {
    const { ctx } = await cargar(partidaId, fecha, clubUsuarioId);
    const j = ctx.jugadores.get(str(jugadorId));
    if (!j || str(j.clubActual) !== str(clubUsuarioId) || !(j.cesion?.opcionCompra > 0)) fallo('No hay opción de compra');
    if (ctx.finanzas(clubUsuarioId).caja < j.cesion.opcionCompra) fallo('No hay presupuesto suficiente');
    return resolverCesion(ctx, j, true);
}

/** Recupera un jugador pagando la recompra pactada (queda pendiente de contrato). */
async function ejercerRecompra(partidaId, clubUsuarioId, jugadorId, fecha) {
    const { ctx } = await cargar(partidaId, fecha, clubUsuarioId);
    const j = ctx.jugadores.get(str(jugadorId));
    const r = j?.recompra;
    if (!r || str(r.club) !== str(clubUsuarioId) || !(r.precio > 0) || mesesHasta(ctx.fecha, r.hasta) < 0) fallo('No hay recompra vigente');
    if (!j.clubActual || j.clubPropietario) fallo('No disponible en este momento');
    if (ctx.finanzas(clubUsuarioId).caja < r.precio) fallo('No hay presupuesto suficiente');
    const doc = await Negociacion.create({
        partidaId: str(partidaId), objetivoId: j._id, tipoObjetivo: 'Jugador', tipoOferta: 'traspaso',
        clubEmisor: str(clubUsuarioId), clubReceptor: j.clubActual, ofertaTraspaso: r.precio, motivo: 'Recompra',
        estadoTraspaso: 'aceptado', estadoContrato: 'negociando', basicoAceptado: true,
        fechaCreacion: ctx.fecha, ultimaModificacion: ctx.fecha
    });
    return doc.toObject();
}

// ---------- Respuesta inmediata (lo que espera tu interfaz) ----------

const respuesta = (estado, mensaje, extra = {}) => ({ estado, mensaje, ...extra });
const avisoVentana = ctx => ventana(ctx.fecha) ? '' : ' Se inscribirá cuando abra el mercado.';

/** Fase 1 con contestación al momento. Crea la negociación o mejora la que ya exista. */
async function negociarOferta(partidaId, clubUsuarioId, jugadorId, condiciones, fecha) {
    validarNumeros(condiciones);
    const { ctx } = await cargar(partidaId, fecha, clubUsuarioId);
    const j = ctx.jugadores.get(str(jugadorId));
    if (!j) fallo('Jugador no encontrado');
    let neg = ctx.negs.find(n => str(n.objetivoId) === str(j._id) && str(n.clubEmisor) === str(clubUsuarioId));
    if (neg && !['negociando', 'aceptado'].includes(neg.estadoTraspaso)) fallo('Esa operación ya está cerrada o pendiente del jugador');

    const cesion = condiciones.tipoOferta === 'cesion';
    if (!neg) {
        neg = await enviarOferta(partidaId, clubUsuarioId, jugadorId, condiciones, fecha);
        ctx.negs.push(neg);
    }
    if (neg.estadoTraspaso === 'aceptado') return respuesta('aceptado', 'Ya hay acuerdo entre clubes. Habla con el jugador.', { neg });
    if ((neg.tipoOferta === 'cesion') !== cesion) fallo('Cancela la oferta anterior antes de cambiar de modalidad');

    const datos = filtrar(condiciones, ['ofertaTraspaso', 'porcentajeFuturaVenta', 'porcentajeSueldo', 'clausulaCompra', 'precioRecompra']);
    if (cesion) {
        datos.ofertaTraspaso = datos.porcentajeSueldo;
        if ((j.salario || 0) * datos.porcentajeSueldo / 100 > ctx.finanzas(clubUsuarioId, neg._id).margenSalarial) fallo('Esa parte de la ficha supera tu margen salarial');
    } else if (datos.ofertaTraspaso > ctx.finanzas(clubUsuarioId, neg._id).caja) {
        fallo('No hay presupuesto suficiente');
    }
    const rondas = (neg.rondas || 0) + 1;
    await guardar(ctx, neg, { ...datos, rondas, contraofertaTraspaso: null, fechaRespuesta: null });

    const rivales = ctx.negs.filter(n => !n.finalizada && str(n._id) !== str(neg._id) && str(n.objetivoId) === str(j._id)).length;
    let r = cesion ? evaluarCesion(ctx, j, neg) : evaluarTraspaso(ctx, j, neg, rivales);

    // La recompra tiene su propio mínimo
    const recompraMinima = redondear(valorActual(ctx, j) * 1.2);
    if (!cesion && r.decision === 'aceptar' && neg.precioRecompra > 0 && neg.precioRecompra < recompraMinima) {
        r = { decision: 'contraoferta', contraoferta: recompraMinima, motivo: 'El precio vale, pero la recompra debe ser mayor' };
    }
    if (r.decision === 'contraoferta' && rondas >= C.RONDAS_MAX) r = { decision: 'rechazar', motivo: 'Se nos ha agotado la paciencia' };

    if (r.decision === 'rechazar') {
        await cerrar(ctx, neg, 'rechazado', r.motivo);
        return respuesta('rechazado', r.motivo, { neg });
    }
    if (r.decision === 'contraoferta') {
        await guardar(ctx, neg, { contraofertaTraspaso: r.contraoferta, motivo: r.motivo });
        return respuesta('negociando', r.motivo, { contraoferta: r.contraoferta, neg });
    }
    if (!cesion) {
        await pasarAJugador(ctx, neg, j, { motivo: r.motivo });
        return respuesta('aceptado', `${r.motivo}. Ya puedes hablar con el jugador.`, { neg });
    }

    // Cesión: el jugador responde en el acto
    if (!evaluarContrato(ctx, j, neg, { cesion: true, ruido: false }).acepta) {
        await cerrar(ctx, neg, 'rechazado', 'El jugador no quiere salir cedido a tu club');
        return respuesta('rechazado', neg.motivo, { neg });
    }
    if (!await ejecutar(ctx, neg)) return respuesta('rechazado', neg.motivo, { neg });
    return respuesta('aceptado', `Cesión cerrada.${avisoVentana(ctx)}`, { neg });
}

/** Fase 2 con contestación al momento, compitiendo con las ofertas rivales. */
async function firmarContrato(partidaId, clubUsuarioId, negId, contrato, fecha) {
    validarNumeros(contrato);
    const { ctx, neg, j } = await cargar(partidaId, fecha, clubUsuarioId, negId);
    if (str(neg.clubEmisor) !== str(clubUsuarioId) || neg.estadoTraspaso !== 'aceptado') fallo('Primero hay que cerrar el acuerdo entre clubes');
    const datos = filtrar(contrato, ['ofertaSueldo', 'ofertaAnios', 'PrimaContrato', 'rolPrometido', 'clausulaRescision']);
    if (!(datos.ofertaSueldo > 0) || !datos.ofertaAnios) fallo('Indica sueldo y años');
    const fin = ctx.finanzas(clubUsuarioId, neg._id);
    if (datos.ofertaSueldo > fin.margenSalarial) fallo('El sueldo supera tu margen salarial');
    const coste = (datos.PrimaContrato || 0) + (neg.tipoOferta === 'traspaso' ? neg.ofertaTraspaso / (neg.cuotas || 1) : 0);
    if (coste > 0 && coste > ctx.clubes.get(str(clubUsuarioId)).presupuestoTraspasos) fallo('No hay presupuesto para el traspaso y la prima');

    const rondasContrato = (neg.rondasContrato || 0) + 1;
    await guardar(ctx, neg, { ...datos, rondasContrato });
    const r = evaluarContrato(ctx, j, neg, { ruido: false });

    if (!r.acepta) {
        if (rondasContrato >= C.RONDAS_MAX) {
            await guardar(ctx, neg, { estadoContrato: 'rechazado' });
            await cerrar(ctx, neg, 'rechazado', 'El jugador ha perdido el interés');
            return respuesta('rechazado', neg.motivo, { neg });
        }
        const x = r.exigencias;
        const pide = {
            contraofertaSueldo: datos.ofertaSueldo < x.contraofertaSueldo ? x.contraofertaSueldo : null,
            contraofertaAños: datos.ofertaAnios !== x.contraofertaAños ? x.contraofertaAños : null,
            contraofertaRol: datos.rolPrometido !== x.contraofertaRol ? x.contraofertaRol : '',
            contraofertaPrima: (datos.PrimaContrato || 0) < x.contraofertaPrima ? x.contraofertaPrima : null
        };
        await guardar(ctx, neg, { ...pide, estadoContrato: 'negociando' });
        return respuesta('negociando', 'Las condiciones todavía no le convencen.', { ...pide, neg });
    }

    const mejorRival = ctx.negs
        .filter(n => !n.finalizada && str(n._id) !== str(neg._id) && str(n.objetivoId) === str(j._id) && n.estadoTraspaso === 'esperando_jugador')
        .map(n => evaluarContrato(ctx, j, n, { ruido: false }))
        .reduce((m, x) => (x.acepta && x.puntuacion > m ? x.puntuacion : m), 0);
    if (mejorRival > r.puntuacion) {
        await guardar(ctx, neg, { estadoContrato: 'rechazado' });
        await cerrar(ctx, neg, 'rechazado', 'El jugador prefiere la propuesta de otro club');
        return respuesta('rechazado', neg.motivo, { neg });
    }
    if (!await ejecutar(ctx, neg)) return respuesta('rechazado', neg.motivo, { neg });
    return respuesta('aceptado', `¡Trato hecho!${avisoVentana(ctx)}`, { neg });
}

/** Renovación de un jugador propio, con contestación al momento. */
async function renovar(partidaId, clubUsuarioId, jugadorId, contrato, fecha) {
    validarNumeros(contrato);
    const { ctx } = await cargar(partidaId, fecha, clubUsuarioId);
    const j = ctx.jugadores.get(str(jugadorId));
    if (!j || str(ctx.propietario(j)) !== str(clubUsuarioId)) fallo('Solo puedes renovar a tus jugadores');
    if (!(contrato.ofertaSueldo > 0) || !contrato.ofertaAnios) fallo('Indica sueldo y años');

    const filtro = { partidaId: str(partidaId), objetivoId: j._id, clubEmisor: str(clubUsuarioId), finalizada: false, tipoOferta: 'renovacion' };
    let neg = (await Negociacion.find(filtro).lean())[0];
    if (!neg) {
        neg = (await Negociacion.create({ ...filtro, tipoObjetivo: 'Jugador', estadoTraspaso: 'aceptado', estadoContrato: 'negociando', ultimaModificacion: ctx.fecha })).toObject();
    }
    const subida = contrato.ofertaSueldo - (j.salario || 0);
    const club = ctx.clubes.get(str(clubUsuarioId));
    if (subida > ctx.finanzas(clubUsuarioId).margenSalarial) fallo('La subida supera tu margen salarial');
    const prima = contrato.PrimaContrato || 0;
    if (prima > ctx.finanzas(clubUsuarioId).caja) fallo('No hay presupuesto para la prima');

    const datos = filtrar(contrato, ['ofertaSueldo', 'ofertaAnios', 'PrimaContrato', 'rolPrometido', 'clausulaRescision']);
    const rondasContrato = (neg.rondasContrato || 0) + 1;
    const r = evaluarContrato(ctx, j, { ...datos, clubEmisor: club._id }, { renovacion: true, ruido: false });
    await guardar(ctx, neg, { ...datos, rondasContrato });

    if (!r.acepta) {
        const x = r.exigencias;
        if (rondasContrato >= C.RONDAS_MAX) {
            await guardar(ctx, neg, { estadoContrato: 'rechazado' });
            await cerrar(ctx, neg, 'rechazado', 'Rechaza la renovación');
            return respuesta('rechazado', neg.motivo, { neg });
        }
        await guardar(ctx, neg, x);
        return respuesta('negociando', 'Todavía no está convencido de renovar.', { ...x, neg });
    }

    const finActual = new Date(j.finContrato);
    await actualizar(ctx, j, {
        finContrato: new Date(Date.UTC(finActual.getFullYear() + datos.ofertaAnios, 5, 30, 12)),
        salario: datos.ofertaSueldo, rolEquipo: datos.rolPrometido || j.rolEquipo, 'estado.satisfaccion': 100,
        'mercado.clausulaRescision': datos.clausulaRescision || 0
    });
    await ajustarSueldos(ctx, club._id, -subida);
    if (prima) await Club.updateOne({ _id: club._id }, { $inc: { presupuestoTraspasos: -prima } });
    await guardar(ctx, neg, { estadoContrato: 'aceptado' });
    await cerrar(ctx, neg, 'aceptado', 'Renovación firmada');
    return respuesta('aceptado', '¡Renovación firmada!', { neg });
}

/** El usuario pide más: la CPU compradora contesta en el acto. */
async function contraofertarVenta(partidaId, clubUsuarioId, negId, opciones, fecha) {
    await responderOferta(partidaId, clubUsuarioId, negId, 'contraoferta', fecha, opciones);
    const { ctx } = await cargar(partidaId, fecha, clubUsuarioId);
    await responderContraofertasUsuario(ctx, negId);
    const neg = (await Negociacion.find({ _id: negId }).lean())[0];
    if (neg.finalizada) return respuesta(neg.estadoTraspaso, neg.motivo, { neg });
    if (neg.estadoTraspaso === 'esperando_jugador') return respuesta('esperando_jugador', 'Aceptan tus condiciones. El jugador decidirá en unos días.', { neg });
    return respuesta('negociando', 'El club comprador mejora su oferta, pero no llega a lo que pides.', { neg });
}

/** Retirar una oferta propia o rechazar una recibida. */
async function abandonar(partidaId, clubUsuarioId, negId, fecha) {
    const { ctx, neg, j } = await cargar(partidaId, fecha, clubUsuarioId, negId);
    const vende = str(neg.clubReceptor) === str(clubUsuarioId);
    if (!vende && str(neg.clubEmisor) !== str(clubUsuarioId)) fallo('No participas en esa operación');
    if (neg.estadoTraspaso === 'acordado') fallo('El acuerdo ya está firmado');
    if (vende && neg.estadoTraspaso === 'esperando_jugador') fallo('Ya has aceptado la oferta');
    if (vende && clausulaPagada(j, neg)) fallo('Han pagado la cláusula: no puedes rechazar');
    await cerrar(ctx, neg, 'rechazado', 'Retirada por el usuario');
}

module.exports = { negociarOferta, firmarContrato, renovar, contraofertarVenta, abandonar, consultar, enviarOferta, mejorarOferta, proponerContrato, responderOferta, ejercerOpcionCompra, ejercerRecompra };
