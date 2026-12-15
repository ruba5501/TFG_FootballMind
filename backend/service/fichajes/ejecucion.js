// Todo lo que modifica plantillas y dinero.
const C = require('./config');
const Jugador = require('../../models/jugador');
const Club = require('../../models/club');
const Negociacion = require('../../models/negociacion');
const { proximaApertura, finTemporada, finContratoNuevo, ventana, mesesHasta } = require('./calendario');
const { rolNatural, estatus } = require('./plantilla');
const { valorActual } = require('./traspaso');
const { aniosIdeales } = require('./contrato');
const { str, redondear, azar } = require('./utils');

const TACTICA_UNICOS = ['capitan', 'penaltis', 'faltasIzquierda', 'faltasDerecha', 'faltasLejanas', 'cornersIzquierda', 'cornersDerecha'];

async function sacarDeClub(clubId, jugadorId) {
    if (!clubId) return;
    await Club.updateOne({ _id: clubId }, {
        $pull: { plantilla: jugadorId, 'tactica.titulares': jugadorId, 'tactica.suplentes': jugadorId, 'tactica.reservas': jugadorId }
    });
    await Promise.all(TACTICA_UNICOS.map(c =>
        Club.updateOne({ _id: clubId, [`tactica.${c}`]: jugadorId }, { $set: { [`tactica.${c}`]: null } })));
}
const meterEnClub = (clubId, jugadorId) => Club.updateOne({ _id: clubId }, {
    $addToSet: { plantilla: jugadorId, 'tactica.reservas': jugadorId },
    $pull: { listaObjetivos: jugadorId }
});

/** delta > 0 libera margen salarial; delta < 0 lo consume. */
async function ajustarSueldos(ctx, clubId, delta) {
    if (!clubId || !delta) return;
    await Club.updateOne({ _id: clubId }, { $inc: { presupuestoSalarios: delta } });
    const c = ctx.clubes.get(str(clubId));
    if (c) c.presupuestoSalarios = (c.presupuestoSalarios || 0) + delta;
}
const parteCesion = (salario, pct) => Math.round((salario || 0) * (pct ?? 100) / 100);

async function pagar(ctx, deId, aId, importe) {
    if (!importe) return;
    for (const [id, signo] of [[deId, -1], [aId, 1]]) {
        if (!id) continue;
        await Club.updateOne({ _id: id }, { $inc: { presupuestoTraspasos: signo * importe } });
        const c = ctx?.clubes.get(str(id));
        if (c) c.presupuestoTraspasos = (c.presupuestoTraspasos || 0) + signo * importe;
    }
}

async function actualizar(ctx, jugador, set) {
    await Jugador.updateOne({ _id: jugador._id }, { $set: set });
    for (const [k, v] of Object.entries(set)) {
        const [a, b] = k.split('.');
        if (b) jugador[a] = { ...jugador[a], [b]: v }; else jugador[a] = v;
    }
}

async function cerrar(ctx, neg, estado, motivo) {
    const cambios = { estadoTraspaso: estado, finalizada: true, motivo, ultimaModificacion: ctx.fecha };
    await Negociacion.updateOne({ _id: neg._id }, { $set: cambios });
    Object.assign(neg, cambios);
}

async function cancelarResto(ctx, jugadorId, exceptoId) {
    const resto = ctx.negs.filter(n => !n.finalizada && str(n.objetivoId) === str(jugadorId) && str(n._id) !== str(exceptoId));
    for (const n of resto) await cerrar(ctx, n, 'cancelado', 'El jugador ha elegido otro destino');
}

/**
 * Inscribe un acuerdo cerrado. Si la ventana está cerrada lo deja 'acordado' con fecha futura.
 * Devuelve true si el acuerdo sigue en pie.
 */
async function ejecutar(ctx, neg) {
    const j = ctx.jugadores.get(str(neg.objetivoId));
    const comprador = ctx.clubes.get(str(neg.clubEmisor));
    if (!j || !comprador) { await cerrar(ctx, neg, 'cancelado', 'Datos no encontrados'); return false; }

    const pre = neg.tipoOferta === 'precontrato';
    const finaliza = pre && neg.estadoTraspaso !== 'acordado' ? new Date(j.finContrato) : null;
    if (!ventana(ctx.fecha) || (finaliza && finaliza > ctx.fecha)) {
        const fechaEjecucion = proximaApertura(finaliza && finaliza > ctx.fecha ? finaliza : ctx.fecha);
        const cambios = { estadoTraspaso: 'acordado', estadoContrato: 'aceptado', fechaEjecucion, ultimaModificacion: ctx.fecha };
        await Negociacion.updateOne({ _id: neg._id }, { $set: cambios });
        Object.assign(neg, cambios);
        await cancelarResto(ctx, j._id, neg._id);
        return true;
    }

    const duenio = ctx.propietario(j);
    const cesion = neg.tipoOferta === 'cesion';
    const traspaso = neg.tipoOferta === 'traspaso';
    if (!pre && (j.clubPropietario || str(duenio) !== str(neg.tipoOferta === 'libre' ? null : neg.clubReceptor))) {
        await cerrar(ctx, neg, 'cancelado', 'El jugador ya no está disponible'); return false;
    }
    const total = traspaso ? neg.ofertaTraspaso : 0;
    const inicial = Math.round(total / (neg.cuotas || 1));
    const prima = neg.PrimaContrato || 0;
    if (str(comprador._id) !== ctx.idUsuario && ctx.plantilla(comprador._id).length >= C.PLANTILLA.maxima + 2) {
        await cerrar(ctx, neg, 'cancelado', 'Plantilla completa'); return false;
    }
    if ((inicial || prima) && inicial + prima > (comprador.presupuestoTraspasos || 0)) {
        await cerrar(ctx, neg, 'cancelado', 'Sin presupuesto'); return false;
    }

    // "Reclamo" atómico: evita ejecutar dos veces el mismo acuerdo
    const tomado = await Negociacion.findOneAndUpdate({ _id: neg._id, finalizada: false },
        { $set: { finalizada: true, estadoTraspaso: 'aceptado', estadoContrato: 'aceptado', ultimaModificacion: ctx.fecha } });
    if (!tomado) return false;
    neg.finalizada = true; neg.estadoTraspaso = 'aceptado';

    const origen = j.clubActual;
    const rol = neg.rolPrometido || rolNatural(j, ctx.plantilla(comprador._id));
    const set = {
        clubActual: comprador._id, dorsal: null, rolEquipo: rol, fechaUltimoFichaje: ctx.fecha, agenteLibreDesde: null,
        estadoClub: cesion ? 'cedido' : 'primerEquipo',
        'mercado.transferible': false, 'mercado.cedible': false, 'mercado.descarteDelegado': null,
        'estado.satisfaccion': 100, 'estado.moral': 100
    };

    if (cesion) {
        set.clubPropietario = duenio;
        set.cesion = {
            hasta: finTemporada(ctx.fecha), porcentajeSueldo: neg.porcentajeSueldo ?? 100,
            opcionCompra: neg.clausulaCompra || 0, compraObligatoria: !!neg.compraObligatoria
        };
    } else {
        const anios = neg.ofertaAnios || aniosIdeales(j.edad);
        set.finContrato = finContratoNuevo(ctx.fecha, anios);
        set.salario = neg.ofertaSueldo || j.salario;
        set['mercado.clausulaRescision'] = neg.clausulaRescision || redondear(valorActual(ctx, j) * azar(1.8, 2.8));

        // Derechos de terceros sobre la venta y nuevos derechos pactados
        for (const d of j.derechosVenta || []) {
            if (total && str(d.club) !== str(duenio)) await pagar(ctx, duenio, d.club, Math.round(total * d.porcentaje / 100));
        }
        set.derechosVenta = traspaso && neg.porcentajeFuturaVenta ? [{ club: duenio, porcentaje: neg.porcentajeFuturaVenta }] : [];
        const recompraHasta = finContratoNuevo(ctx.fecha, Math.min(3, anios));
        set.recompra = traspaso && neg.precioRecompra
            ? { club: duenio, precio: neg.precioRecompra, hasta: recompraHasta }
            : { club: null, precio: 0, hasta: null };
    }

    if (traspaso) {
        await pagar(ctx, comprador._id, duenio, inicial);
        const pagos = [];
        for (let i = 1; i < (neg.cuotas || 1); i++) {
            const fecha = new Date(ctx.fecha); fecha.setFullYear(fecha.getFullYear() + i);
            pagos.push({ fecha, importe: inicial, aClub: duenio, concepto: 'plazo' });
        }
        const variables = (neg.variables || []).map(v => ({
            jugador: j._id, aClub: duenio, tipo: v.tipo, umbral: v.umbral, importe: v.importe, fechaRevision: finTemporada(ctx.fecha)
        }));
        await Club.updateOne({ _id: comprador._id }, { $push: { pagosPendientes: { $each: pagos }, variablesPendientes: { $each: variables } } });
        // La foto en memoria debe reflejarlo ya, para las decisiones de este mismo turno
        comprador.pagosPendientes = [...(comprador.pagosPendientes || []), ...pagos];
        comprador.variablesPendientes = [...(comprador.variablesPendientes || []), ...variables];
    }
    await pagar(ctx, comprador._id, null, prima);

    const sueldoAnterior = j.salario || 0;
    if (cesion) {
        const parte = parteCesion(sueldoAnterior, set.cesion.porcentajeSueldo);
        await ajustarSueldos(ctx, duenio, parte);
        await ajustarSueldos(ctx, comprador._id, -parte);
    } else {
        await ajustarSueldos(ctx, origen, sueldoAnterior);
        await ajustarSueldos(ctx, comprador._id, -(set.salario || 0));
    }

    ctx.mover(j, comprador._id);
    await actualizar(ctx, j, set);
    await sacarDeClub(origen, j._id);
    await meterEnClub(comprador._id, j._id);
    await cancelarResto(ctx, j._id, neg._id);
    console.log(`[FICHAJE] ${j.nombre} -> ${comprador.nombre} (${neg.tipoOferta}${total ? `, ${total}` : ''})`);
    return true;
}

async function liberar(ctx, j) {
    const origen = j.clubActual;
    await ajustarSueldos(ctx, origen, j.salario || 0);
    ctx.mover(j, null);
    await actualizar(ctx, j, {
        clubActual: null, clubPropietario: null, cesion: {}, agenteLibreDesde: ctx.fecha, estadoClub: 'primerEquipo',
        dorsal: null, 'mercado.clausulaRescision': 0, 'mercado.transferible': false, 'mercado.cedible': false, 'mercado.descarteDelegado': null
    });
    await sacarDeClub(origen, j._id);
}

/** Termina la cesión: compra (obligatoria o decidida por la CPU) o regreso. */
async function resolverCesion(ctx, j, forzarCompra = false) {
    const cesionario = ctx.clubes.get(str(j.clubActual));
    const duenio = j.clubPropietario;
    const { opcionCompra, compraObligatoria, porcentajeSueldo, sinAjusteSalarial } = j.cesion || {};
    const parte = sinAjusteSalarial ? 0 : parteCesion(j.salario, porcentajeSueldo);
    const quiereComprar = opcionCompra > 0 && cesionario && (compraObligatoria || forzarCompra || (
        str(cesionario._id) !== ctx.idUsuario && valorActual(ctx, j) >= opcionCompra * 0.9 &&
        ctx.finanzas(cesionario._id).caja >= opcionCompra &&
        ['clave', 'importante'].includes(estatus(j, ctx.plantilla(cesionario._id)))));

    if (quiereComprar) {
        await pagar(ctx, cesionario._id, duenio, opcionCompra);
        const resto = (j.salario || 0) - parte;
        await ajustarSueldos(ctx, cesionario._id, -resto);
        await ajustarSueldos(ctx, duenio, resto);
        await actualizar(ctx, j, {
            clubPropietario: null, cesion: {}, estadoClub: 'primerEquipo',
            finContrato: finContratoNuevo(ctx.fecha, aniosIdeales(j.edad)), fechaUltimoFichaje: ctx.fecha
        });
        return 'comprado';
    }
    const origen = j.clubActual;
    await ajustarSueldos(ctx, origen, parte);
    await ajustarSueldos(ctx, duenio, -parte);
    ctx.mover(j, duenio);
    await actualizar(ctx, j, { clubActual: duenio, clubPropietario: null, cesion: {}, estadoClub: 'primerEquipo', rolEquipo: 'suplente' });
    await sacarDeClub(origen, j._id);
    await meterEnClub(duenio, j._id);
    return 'devuelto';
}

/** Cesiones creadas por la versión anterior (sin clubPropietario). */
async function migrarCesionesAntiguas(ctx) {
    const antiguos = [...ctx.jugadores.values()].filter(j => j.estadoClub === 'cedido' && !j.clubPropietario && j.clubActual);
    if (!antiguos.length) return;
    const negs = await Negociacion.find({
        partidaId: ctx.partidaId, objetivoId: { $in: antiguos.map(j => j._id) }, tipoOferta: 'cesion', finalizada: true, estadoTraspaso: 'aceptado'
    }).sort({ ultimaModificacion: -1 }).lean();

    for (const j of antiguos) {
        const n = negs.find(x => str(x.objetivoId) === str(j._id) && str(x.clubEmisor) === str(j.clubActual));
        if (!n) continue;
        const original = j.fechaFinContratoOriginal && new Date(j.fechaFinContratoOriginal).getFullYear() > 1971
            ? j.fechaFinContratoOriginal : j.finContrato;
        const set = {
            clubPropietario: n.clubReceptor, finContrato: original, fechaFinContratoOriginal: null,
            cesion: { hasta: finTemporada(new Date(n.ultimaModificacion)), porcentajeSueldo: n.porcentajeSueldo ?? n.ofertaTraspaso ?? 100, opcionCompra: n.clausulaCompra || 0, compraObligatoria: false, sinAjusteSalarial: true }
        };
        await actualizar(ctx, j, set);
    }
}

/** Vencimientos diarios: plazos, variables, cesiones y contratos. Robusto si el juego salta días. */
async function procesarVencimientos(ctx) {
    for (const club of ctx.clubes.values()) {
        const pagos = (club.pagosPendientes || []).filter(p => new Date(p.fecha) <= ctx.fecha);
        for (const p of pagos) await pagar(ctx, club._id, p.aClub, p.importe);
        const vars = (club.variablesPendientes || []).filter(v => new Date(v.fechaRevision) <= ctx.fecha);
        const siguen = [];
        for (const v of vars) {
            const j = ctx.jugadores.get(str(v.jugador));
            const logrado = (j?.statsTemporada || []).reduce((s, x) => s + (v.tipo === 'goles' ? x.goles : x.pj), 0) >= v.umbral;
            if (logrado) await pagar(ctx, club._id, v.aClub, v.importe);
            else if (j && str(j.clubActual) === str(club._id)) {
                const fechaRevision = finTemporada(ctx.fecha);
                siguen.push({ ...v, fechaRevision });
            }
        }
        if (pagos.length || vars.length) {
            club.pagosPendientes = (club.pagosPendientes || []).filter(p => !pagos.includes(p));
            club.variablesPendientes = [...(club.variablesPendientes || []).filter(v => !vars.includes(v)), ...siguen];
            await Club.updateOne({ _id: club._id }, { $set: { pagosPendientes: club.pagosPendientes, variablesPendientes: club.variablesPendientes } });
        }
    }

    await migrarCesionesAntiguas(ctx);
    for (const j of ctx.jugadores.values()) {
        if (j.clubPropietario && j.cesion?.hasta && new Date(j.cesion.hasta) <= ctx.fecha) await resolverCesion(ctx, j);
    }

    // Primero los acuerdos a futuro, después los contratos que expiran
    for (const neg of ctx.negs.filter(n => !n.finalizada && n.estadoTraspaso === 'acordado')) {
        if (ventana(ctx.fecha) && new Date(neg.fechaEjecucion) <= ctx.fecha) await ejecutar(ctx, neg);
    }
    const apalabrados = new Set(ctx.negs.filter(n => !n.finalizada && n.tipoOferta === 'precontrato' && n.estadoTraspaso === 'acordado').map(n => str(n.objetivoId)));
    for (const j of ctx.jugadores.values()) {
        if (j.clubActual && !j.clubPropietario && !apalabrados.has(str(j._id)) && mesesHasta(ctx.fecha, j.finContrato) < 0) await liberar(ctx, j);
    }
}

module.exports = { ajustarSueldos, ejecutar, cerrar, resolverCesion, procesarVencimientos, liberar, actualizar };
