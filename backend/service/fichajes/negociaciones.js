// Máquina de estados: negociando -> (aceptado) -> esperando_jugador -> aceptado | acordado
const C = require('./config');
const { primaExigida } = require('../staff');
const Club = require('../../models/club');
const Negociacion = require('../../models/negociacion');
const { evaluarTraspaso, evaluarCesion, valorEfectivo, valorActual } = require('./traspaso');
const { evaluarContrato, aniosIdeales } = require('./contrato');
const { sueldoDemandado } = require('./valoracion');
const { rolNatural } = require('./plantilla');
const { ejecutar, cerrar, actualizar, ajustarSueldos } = require('./ejecucion');
const { finContratoNuevo, mesesHasta } = require('./calendario');
const { str, azar, redondear, sumarDias } = require('./utils');

async function guardar(ctx, neg, cambios) {
    cambios.ultimaModificacion = ctx.fecha;
    await Negociacion.updateOne({ _id: neg._id }, { $set: cambios });
    Object.assign(neg, cambios);
}

/** Pasa a la fase de contrato. Los compradores CPU proponen sus condiciones aquí. */
async function pasarAJugador(ctx, neg, j, extra = {}) {
    const esUsuario = str(neg.clubEmisor) === ctx.idUsuario;
    if (esUsuario) {
        return guardar(ctx, neg, { ...extra, estadoTraspaso: 'aceptado', basicoAceptado: true, estadoContrato: 'negociando', leidaPorUsuario: false });
    }
    const hayUsuario = ctx.negs.some(n => !n.finalizada && str(n.objetivoId) === str(j._id) && str(n.clubEmisor) === ctx.idUsuario);
    const demanda = sueldoDemandado(j, ctx.repLiga(neg.clubEmisor));
    const margen = ctx.finanzas(neg.clubEmisor, neg._id).margenSalarial;
    const sueldo = neg.tipoOferta === 'cesion' ? j.salario : redondear(Math.min(demanda * azar(0.98, 1.2),
        ctx.plantilla(neg.clubEmisor).length < C.PLANTILLA.minima ? Math.max(margen, demanda * 0.85) : margen));
    return guardar(ctx, neg, {
        ...extra, estadoTraspaso: 'esperando_jugador', basicoAceptado: true, estadoContrato: 'negociando',
        ofertaSueldo: sueldo, ofertaAnios: aniosIdeales(j.edad), PrimaContrato: neg.tipoOferta === 'libre' ? redondear(primaExigida(demanda * 0.5, j, ctx.direccion(neg.clubEmisor))) : 0,
        rolPrometido: rolNatural(j, ctx.plantilla(neg.clubEmisor)),
        fechaDecisionJugador: sumarDias(ctx.fecha, hayUsuario ? 5 : 2)
    });
}

/** Respuesta de los vendedores CPU (varias ofertas por un jugador = puja). */
async function responderVendedores(ctx) {
    const porJugador = new Map();
    for (const n of ctx.negs) {
        if (n.finalizada || n.estadoTraspaso !== 'negociando' || str(n.clubReceptor) === ctx.idUsuario) continue;
        if (n.contraofertaTraspaso != null && str(n.clubEmisor) === ctx.idUsuario) continue; // turno del usuario
        const k = str(n.objetivoId);
        if (!porJugador.has(k)) porJugador.set(k, []);
        porJugador.get(k).push(n);
    }

    for (const [jid, ofertas] of porJugador) {
        const j = ctx.jugadores.get(jid);
        if (!j) { for (const n of ofertas) await cerrar(ctx, n, 'cancelado', 'Jugador inexistente'); continue; }
        ofertas.sort((a, b) => valorEfectivo(ctx, j, b) - valorEfectivo(ctx, j, a));

        for (const n of ofertas) {
            if (n.finalizada || (n.fechaRespuesta && new Date(n.fechaRespuesta) > ctx.fecha)) continue;
            if (!j.clubActual || j.clubPropietario || str(ctx.propietario(j)) !== str(n.clubReceptor)) {
                await cerrar(ctx, n, 'cancelado', 'El jugador ya no está disponible'); continue;
            }
            const cesion = n.tipoOferta === 'cesion';
            if (cesion && n.porcentajeSueldo == null) n.porcentajeSueldo = n.ofertaTraspaso ?? 100; // formato antiguo
            const r = cesion ? evaluarCesion(ctx, j, n) : evaluarTraspaso(ctx, j, n, ofertas.length - 1);
            const esUsuario = str(n.clubEmisor) === ctx.idUsuario;

            if (r.decision === 'aceptar') { await pasarAJugador(ctx, n, j, { motivo: r.motivo }); continue; }
            if (r.decision === 'rechazar') { await cerrar(ctx, n, 'rechazado', r.motivo); continue; }

            const base = { rondas: (n.rondas || 0) + 1, motivo: r.motivo };
            if (esUsuario) {
                await guardar(ctx, n, {
                    ...base, leidaPorUsuario: false,
                    ...(cesion ? { contraofertaTraspaso: r.contraoferta } : { contraofertaTraspaso: r.contraoferta, tuContraofertaFuturaVenta: r.futuraVenta })
                });
                continue;
            }
            // Comprador CPU: acepta, sube parcialmente o se retira según su techo
            if (cesion) {
                const cambio = r.campo === 'clausulaCompra' ? { clausulaCompra: r.contraoferta } : { porcentajeSueldo: r.contraoferta, ofertaTraspaso: r.contraoferta };
                await pasarAJugador(ctx, n, j, { ...base, ...cambio }); continue;
            }
            const caja = ctx.finanzas(n.clubEmisor, n._id).caja;
            const extras = (n.variables || []).reduce((t, v) => t + v.importe, 0);
            const techo = Math.min(n.techoPuja ?? valorActual(ctx, j) * 1.3, caja - extras);
            if (r.contraoferta <= techo) {
                await pasarAJugador(ctx, n, j, { ...base, ofertaTraspaso: r.contraoferta, porcentajeFuturaVenta: r.futuraVenta });
            } else if (techo > n.ofertaTraspaso * 1.03 && base.rondas < C.RONDAS_MAX) {
                await guardar(ctx, n, { ...base, ofertaTraspaso: redondear(Math.min(techo, (n.ofertaTraspaso + r.contraoferta) / 2)), fechaRespuesta: sumarDias(ctx.fecha, 1) });
            } else {
                await cerrar(ctx, n, 'rechazado', 'El comprador se retira de la puja');
            }
        }
    }
}

/** El usuario es vendedor y ha pedido más: la CPU compradora contesta. Y caducan las ofertas ignoradas. */
async function responderContraofertasUsuario(ctx, soloId = null) {
    for (const n of ctx.negs) {
        if (soloId && str(n._id) !== str(soloId)) continue;
        if (n.finalizada || n.estadoTraspaso !== 'negociando' || str(n.clubReceptor) !== ctx.idUsuario) continue;
        const j = ctx.jugadores.get(str(n.objetivoId));
        if (!j || str(j.clubActual) !== ctx.idUsuario) { await cerrar(ctx, n, 'cancelado', 'Jugador no disponible'); continue; }

        if (n.contraofertaTraspaso == null) {
            if ((ctx.fecha - new Date(n.ultimaModificacion)) / 864e5 > C.DIAS_CADUCIDAD_OFERTA) await cerrar(ctx, n, 'cancelado', 'Oferta caducada');
            continue;
        }
        if (n.tipoOferta === 'cesion') {
            // La CPU asume hasta 20 puntos más de ficha; si pides más, propone un punto intermedio
            const pedido = Math.min(100, n.contraofertaTraspaso), ofrecido = n.porcentajeSueldo ?? n.ofertaTraspaso;
            const rondas = (n.rondas || 0) + 1;
            const clausula = n.tuContraofertaClausulaCompra || 0;
            if (pedido <= ofrecido + 20) {
                await pasarAJugador(ctx, n, j, {
                    rondas, porcentajeSueldo: pedido, ofertaTraspaso: pedido,
                    clausulaCompra: clausula && clausula <= valorActual(ctx, j) * 1.1 ? clausula : 0
                });
            } else if (rondas < C.RONDAS_MAX) {
                const medio = Math.round((pedido + ofrecido) / 2);
                await guardar(ctx, n, { rondas, porcentajeSueldo: medio, ofertaTraspaso: medio, contraofertaTraspaso: null, leidaPorUsuario: false });
            } else {
                await cerrar(ctx, n, 'rechazado', 'No pueden asumir esa parte de la ficha');
            }
            continue;
        }

        const caja = ctx.finanzas(n.clubEmisor, n._id).caja;
        const techo = Math.min(n.techoPuja ?? valorActual(ctx, j) * 1.3, caja - (n.variables || []).reduce((t, v) => t + v.importe, 0));
        const rondas = (n.rondas || 0) + 1;
        // La futura venta que pidas encarece la operación para el comprador
        const futura = n.tuContraofertaFuturaVenta ?? n.porcentajeFuturaVenta ?? 0;
        const extraFutura = Math.max(0, futura - (n.porcentajeFuturaVenta || 0)) / 200;
        const recompraValida = n.tuContraofertaRecompra >= valorActual(ctx, j) * 1.5 ? n.tuContraofertaRecompra : n.precioRecompra;
        if (n.contraofertaTraspaso * (1 + extraFutura) <= techo) {
            await pasarAJugador(ctx, n, j, {
                rondas, ofertaTraspaso: n.contraofertaTraspaso,
                porcentajeFuturaVenta: futura,
                precioRecompra: recompraValida
            });
        } else if (rondas < C.RONDAS_MAX && techo > n.ofertaTraspaso) {
            await guardar(ctx, n, { rondas, ofertaTraspaso: redondear((n.ofertaTraspaso + techo) / 2), contraofertaTraspaso: null, leidaPorUsuario: false });
        } else {
            await cerrar(ctx, n, 'rechazado', 'La contraoferta es demasiado alta');
        }
    }
}

/** Libera el presupuesto retenido por operaciones que el usuario deja abandonadas. */
async function caducarPendientesUsuario(ctx) {
    for (const n of ctx.negs) {
        if (n.finalizada || str(n.clubEmisor) !== ctx.idUsuario) continue;
        const suTurno = n.estadoTraspaso === 'aceptado' || (n.estadoTraspaso === 'negociando' && n.contraofertaTraspaso != null);
        if (suTurno && (ctx.fecha - new Date(n.ultimaModificacion)) / 864e5 > C.DIAS_CADUCIDAD_OFERTA) {
            await cerrar(ctx, n, 'cancelado', 'Operación abandonada');
        }
    }
}

/** El jugador compara todas las propuestas y elige la mejor. */
async function decidirJugadores(ctx) {
    const grupos = new Map();
    for (const n of ctx.negs) {
        if (n.finalizada || n.estadoTraspaso !== 'esperando_jugador') continue;
        const k = str(n.objetivoId);
        if (!grupos.has(k)) grupos.set(k, []);
        grupos.get(k).push(n);
    }

    for (const [jid, props] of grupos) {
        if (!props.some(n => new Date(n.fechaDecisionJugador) <= ctx.fecha)) continue;
        const j = ctx.jugadores.get(jid);
        if (!j) continue;
        const notas = props.map(neg => ({
            neg, ...evaluarContrato(ctx, j, neg, { cesion: neg.tipoOferta === 'cesion' })
        })).sort((a, b) => b.puntuacion - a.puntuacion);
        const ganadora = notas.find(x => x.acepta);

        if (ganadora && await ejecutar(ctx, ganadora.neg)) continue; // ejecutar() cancela el resto

        for (const { neg, acepta, exigencias } of notas) {
            if (neg.finalizada || acepta) continue;
            const rondasContrato = (neg.rondasContrato || 0) + 1;
            if (str(neg.clubEmisor) === ctx.idUsuario && rondasContrato < C.RONDAS_MAX) {
                await guardar(ctx, neg, { ...exigencias, rondasContrato, estadoTraspaso: 'aceptado', estadoContrato: 'negociando', leidaPorUsuario: false });
            } else {
                await guardar(ctx, neg, { estadoContrato: 'rechazado', rondasContrato });
                await cerrar(ctx, neg, 'rechazado', 'El jugador rechaza las condiciones');
            }
        }
    }
}

/** Renovaciones del usuario enviadas por la UI (tipoOferta 'renovacion'). */
async function decidirRenovaciones(ctx) {
    const docs = await Negociacion.find({
        partidaId: ctx.partidaId, finalizada: false, tipoObjetivo: 'Jugador', tipoOferta: 'renovacion',
        estadoTraspaso: 'esperando_jugador', fechaDecisionJugador: { $lte: ctx.fecha }
    }).lean();
    for (const n of docs) {
        const j = ctx.jugadores.get(str(n.objetivoId));
        if (!j || !j.clubActual) { await cerrar(ctx, n, 'cancelado', 'Jugador no disponible'); continue; }
        const r = evaluarContrato(ctx, j, { ...n, clubEmisor: ctx.propietario(j) }, { renovacion: true });
        if (r.acepta) {
            // La renovación también consume margen salarial y paga su prima
            const duenio = ctx.propietario(j);
            await ajustarSueldos(ctx, duenio, (j.salario || 0) - (n.ofertaSueldo || j.salario || 0));
            if (n.PrimaContrato) await Club.updateOne({ _id: duenio }, { $inc: { presupuestoTraspasos: -n.PrimaContrato } });
            await actualizar(ctx, j, {
                finContrato: finContratoNuevo(ctx.fecha, (n.ofertaAnios || 3) + 1), salario: n.ofertaSueldo || j.salario,
                rolEquipo: n.rolPrometido || j.rolEquipo, 'estado.satisfaccion': 100,
                ...(n.clausulaRescision ? { 'mercado.clausulaRescision': n.clausulaRescision } : {})
            });
            await guardar(ctx, n, { estadoContrato: 'aceptado' });
            await cerrar(ctx, n, 'aceptado', 'Renovación firmada');
        } else {
            await guardar(ctx, n, { ...r.exigencias, estadoContrato: 'rechazado' });
            await cerrar(ctx, n, 'rechazado', 'Rechaza la renovación');
        }
    }
}

/** ¿Puede este jugador recibir ofertas de este club ahora? Devuelve la modalidad o null. */
function modalidadPara(ctx, j, compradorId) {
    if (j.clubPropietario) return null;
    if (!j.clubActual) return 'libre';
    if (str(j.clubActual) === str(compradorId)) return null;
    if (mesesHasta(ctx.fecha, j.finContrato) <= 6) return 'precontrato';
    return 'traspaso';
}

module.exports = { caducarPendientesUsuario, responderVendedores, responderContraofertasUsuario, decidirJugadores, decidirRenovaciones, pasarAJugador, guardar, modalidadPara };
