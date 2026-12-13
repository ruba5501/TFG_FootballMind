// Cerebro de los clubes CPU.
const C = require('./config');
const Jugador = require('../../models/jugador');
const Negociacion = require('../../models/negociacion');
const { ventana, mesesHasta, finContratoNuevo } = require('./calendario');
const { necesidades, estatus, lineaDe, nivelEsperado } = require('./plantilla');
const { sueldoDemandado, valorDeMercado } = require('./valoracion');
const { valorActual, precioPedido } = require('./traspaso');
const { evaluarContrato, aniosIdeales } = require('./contrato');
const { pasarAJugador, modalidadPara } = require('./negociaciones');
const { actualizar, ajustarSueldos } = require('./ejecucion');
const { str, azar, elegir, redondear, sumarDias, clamp } = require('./utils');

const esCPU = (ctx, c) => !c.esFilial && str(c._id) !== ctx.idUsuario;

const recienFichado = (ctx, j) => j.fechaUltimoFichaje &&
    -mesesHasta(ctx.fecha, j.fechaUltimoFichaje) < C.ENFRIAMIENTO_MESES;

function indicePorLinea(ctx) {
    const idx = new Map();
    for (const j of ctx.jugadores.values()) {
        const l = lineaDe(j);
        if (!idx.has(l)) idx.set(l, []);
        idx.get(l).push(j);
    }
    return idx;
}

/** Mejor objetivo asumible para cubrir una necesidad. */
function buscarObjetivo(ctx, club, nec, idx, { soloCesion = false, urgente = false } = {}) {
    const v = ventana(ctx.fecha);
    const fin = ctx.finanzas(club._id);
    const caja = fin.caja * (v?.gastoMax ?? 0.5);
    const suelo = urgente ? nec.nivel - 14 : Math.max(nec.nivel - 5, nec.falta ? 0 : nec.calidad + 1);
    const ocupados = new Set(ctx.negs.filter(n => !n.finalizada &&
        (str(n.clubEmisor) === str(club._id) || n.estadoTraspaso === 'acordado')).map(n => str(n.objetivoId)));
    const opciones = [];

    for (const j of idx.get(nec.linea) || []) {
        if (j.valoracion < suelo || j.valoracion > nec.nivel + 10) continue;
        if (ocupados.has(str(j._id)) || recienFichado(ctx, j)) continue;
        const modalidad = modalidadPara(ctx, j, club._id);
        if (!modalidad || (urgente && modalidad !== 'libre')) continue;

        const duenio = j.clubActual && ctx.clubes.get(str(j.clubActual));
        if (duenio && (duenio.reputacion || 45) - (club.reputacion || 45) > 18 && !j.mercado?.transferible && !j.mercado?.cedible) continue;
        const sueldo = sueldoDemandado(j, ctx.repLiga(club._id));
        if (!urgente && sueldo > fin.margenSalarial) continue;
        if (soloCesion) {
            const rol = duenio && estatus(j, ctx.plantilla(duenio._id));
            if (modalidad !== 'traspaso' || !(j.mercado?.cedible || ['reserva', 'promesa'].includes(rol))) continue;
        }
        const coste = modalidad === 'traspaso' && !soloCesion ? precioPedido(ctx, j, club._id) : 0;
        if (coste > caja * 1.1) continue;

        let nota = j.valoracion * 2 - (coste / Math.max(1, caja)) * 20;
        if (modalidad !== 'traspaso') nota += 8;
        if (j.mercado?.transferible) nota += 6;
        if (club.filosofiaFichajes === 'jovenes_promesas' || club.filosofiaFichajes === 'cantera') nota += (25 - j.edad) * 1.5 + (j.potencial - j.valoracion);
        if (club.filosofiaFichajes === 'estrellas') nota += (j.valoracion - nec.nivel) * 3;
        if (club.filosofiaFichajes === 'veteranos') nota += (j.edad - 27) * 1.5;
        else if (j.edad > 32) nota -= 12;
        opciones.push({ j, modalidad: soloCesion ? 'cesion' : modalidad, nota: nota + azar(0, 15) });
    }
    return opciones.sort((a, b) => b.nota - a.nota)[0];
}

async function crearOferta(ctx, club, j, modalidad, urgencia = 20) {
    // Tope de fichas contando también las ofertas aún sin respuesta
    const enCurso = ctx.negs.filter(n => !n.finalizada && str(n.clubEmisor) === str(club._id) && n.estadoTraspaso === 'negociando').length;
    if (ctx.finanzas(club._id).fichas + enCurso >= C.PLANTILLA.maxima) return null;
    const base = {
        partidaId: ctx.partidaId, objetivoId: j._id, tipoObjetivo: 'Jugador', tipoOferta: modalidad,
        clubEmisor: club._id, clubReceptor: j.clubActual || undefined, estadoTraspaso: 'negociando',
        fechaCreacion: ctx.fecha, ultimaModificacion: ctx.fecha, fechaRespuesta: sumarDias(ctx.fecha, 1), leidaPorUsuario: false
    };
    if (modalidad === 'traspaso') {
        const valor = valorActual(ctx, j);
        const caja = ctx.finanzas(club._id).caja * (ventana(ctx.fecha)?.gastoMax ?? 0.5);
        const techo = redondear(valor * clamp(1.15 + urgencia / 150, 1.15, 1.8));
        const clausula = j.mercado?.clausulaRescision || 0;
        const activaClausula = clausula > 0 && clausula <= techo && clausula <= caja;
        let precio = activaClausula ? clausula : redondear(Math.min(valor * azar(0.9, 1.2), techo));
        const cuotas = !activaClausula && precio > caja * 0.6 ? elegir([2, 3, 4]) : 1;
        if (precio > caja) precio = Math.floor(caja); // los plazos aplazan el pago, no amplían el presupuesto
        if (precio < valor * 0.5) return null;
        Object.assign(base, {
            ofertaTraspaso: precio, cuotas, techoPuja: Math.max(techo, precio),
            porcentajeFuturaVenta: j.edad <= 23 && Math.random() < 0.4 ? elegir([10, 15, 20]) : 0,
            variables: precio > valor && precio * 1.1 <= caja && Math.random() < 0.3 ? [{ tipo: 'partidos', umbral: 20, importe: redondear(precio * 0.1) }] : []
        });
    } else if (modalidad === 'cesion') {
        Object.assign(base, {
            porcentajeSueldo: elegir([50, 60, 70, 80, 100]),
            clausulaCompra: Math.random() < 0.35 ? redondear(valorActual(ctx, j) * 1.25) : 0
        });
        base.ofertaTraspaso = base.porcentajeSueldo; // tus vistas muestran aquí el % de ficha
        if ((j.salario || 0) * base.porcentajeSueldo / 100 > ctx.finanzas(club._id).margenSalarial) return null;
    } else {
        base.ofertaTraspaso = 0;
    }

    try {
        const doc = await Negociacion.create(base);
        const neg = doc.toObject();
        ctx.negs.push(neg);
        if (modalidad === 'libre' || modalidad === 'precontrato') await pasarAJugador(ctx, neg, j);
        return neg;
    } catch (e) {
        if (e.code === 11000) return null; // ya había una oferta activa
        throw e;
    }
}

/** Una jornada de actividad de los compradores. */
async function ofertar(ctx) {
    const v = ventana(ctx.fecha);
    const idx = indicePorLinea(ctx);
    const clubes = [...ctx.clubes.values()].filter(c => esCPU(ctx, c));
    const actividad = v ? v.actividad * (v.esCierre ? 2 : 1) : 0.015; // fuera de ventana: solo acuerdos a futuro

    for (const club of clubes) {
        const plantilla = ctx.plantilla(club._id);
        const urgente = plantilla.length < C.PLANTILLA.minima;
        if (!urgente && Math.random() > actividad) continue;
        if (ctx.finanzas(club._id).fichas >= C.PLANTILLA.maxima) continue;
        const nec = necesidades(club, plantilla)[0];
        if (!nec) continue;

        const soloCesion = !!v && !urgente && Math.random() < v.probCesion;
        let obj = buscarObjetivo(ctx, club, nec, idx, { soloCesion });
        if (!obj && urgente) obj = buscarObjetivo(ctx, club, nec, idx, { urgente: true });
        if (!obj || (!v && obj.modalidad === 'traspaso' && Math.random() < 0.7)) continue;
        await crearOferta(ctx, club, obj.j, obj.modalidad, nec.urgencia);
    }
    if (v) await guerraDePujas(ctx, clubes);
}

/** Otros clubes se suben a las operaciones por jugadores atractivos (incluidas las del usuario). */
async function guerraDePujas(ctx, clubes) {
    const calientes = ctx.negs.filter(n => !n.finalizada && n.tipoOferta === 'traspaso' && n.estadoTraspaso !== 'acordado');
    const vistos = new Set();
    for (const n of calientes) {
        const j = ctx.jugadores.get(str(n.objetivoId));
        if (!j || vistos.has(str(j._id))) continue;
        vistos.add(str(j._id));
        const pujadores = calientes.filter(x => str(x.objetivoId) === str(j._id));
        const atractivo = j.valoracion >= 76 || (j.edad <= 22 && j.potencial >= 82);
        if (!atractivo || pujadores.length >= 4 || Math.random() > 0.25) continue;

        const precio = valorActual(ctx, j);
        const candidatos = clubes.filter(c => {
            if (str(c._id) === str(j.clubActual) || pujadores.some(p => str(p.clubEmisor) === str(c._id))) return false;
            const nivel = nivelEsperado(c);
            if (j.valoracion < nivel - 3 || j.valoracion > nivel + 12 || c.presupuestoTraspasos < precio) return false;
            return ctx.finanzas(c._id).margenSalarial >= sueldoDemandado(j, ctx.repLiga(c._id));
        });
        if (candidatos.length) await crearOferta(ctx, elegir(candidatos), j, 'traspaso', 45);
    }
}

/** Ofertas que recibe el usuario: de clubes que de verdad necesitan a SU jugador. */
async function ofertarAlUsuario(ctx) {
    const propios = ctx.plantilla(ctx.idUsuario).filter(j => !j.clubPropietario && !recienFichado(ctx, j));
    const clubes = [...ctx.clubes.values()].filter(c => esCPU(ctx, c));
    let enviadas = 0;
    for (const j of [...propios].sort(() => Math.random() - 0.5)) {
        if (enviadas >= C.MAX_OFERTAS_USUARIO_DIA) break;
        const listado = j.mercado?.transferible || j.mercado?.cedible;
        const prob = listado ? 0.35 : j.valoracion >= 80 || j.potencial >= 85 ? 0.04 : 0.008;
        if (Math.random() > prob) continue;

        const interesados = clubes.filter(c => {
            const nivel = nivelEsperado(c);
            return j.valoracion >= nivel - 5 && j.valoracion <= nivel + 12 &&
                necesidades(c, ctx.plantilla(c._id)).some(n => n.linea === lineaDe(j));
        });
        if (!interesados.length) continue;
        const modalidad = modalidadPara(ctx, j, interesados[0]._id) === 'precontrato' ? 'precontrato'
            : j.mercado?.cedible && !j.mercado?.transferible ? 'cesion' : 'traspaso';
        if (await crearOferta(ctx, elegir(interesados), j, modalidad, 30)) enviadas++;
    }
}

/** Renovaciones, y limpieza de plantilla al abrirse el mercado. */
async function gestionarPlantillas(ctx) {
    for (const club of ctx.clubes.values()) {
        if (str(club._id) === ctx.idUsuario) continue;
        const plantilla = ctx.plantilla(club._id);
        for (const j of plantilla) {
            if (j.clubPropietario || mesesHasta(ctx.fecha, j.finContrato) > 12 || Math.random() > 0.2) continue;
            if (ctx.negs.some(n => !n.finalizada && str(n.objetivoId) === str(j._id) && n.estadoTraspaso === 'acordado')) continue;
            const rol = estatus(j, plantilla);
            const interesa = rol !== 'reserva' && (j.edad < 34 || rol === 'clave') || plantilla.length <= C.PLANTILLA.minima;
            if (!interesa) { await actualizar(ctx, j, { 'mercado.transferible': true }); continue; }

            const sueldo = redondear(sueldoDemandado(j, ctx.repLiga(club._id)) * azar(0.95, 1.12));
            const anios = aniosIdeales(j.edad);
            const r = evaluarContrato(ctx, j, { clubEmisor: club._id, ofertaSueldo: sueldo, ofertaAnios: anios, rolPrometido: rol }, { renovacion: true });
            const subida = sueldo - (j.salario || 0);
            if (r.acepta && sueldo - (j.salario || 0) <= ctx.finanzas(club._id).margenSalarial) {
                await actualizar(ctx, j, {
                    finContrato: finContratoNuevo(ctx.fecha, anios + 1), salario: sueldo, rolEquipo: rol,
                    'estado.satisfaccion': 100, 'mercado.transferible': false,
                    'mercado.clausulaRescision': redondear(valorActual(ctx, j) * azar(2, 3))
                });
                await ajustarSueldos(ctx, club._id, -subida);
            }
        }

        const v = ventana(ctx.fecha);
        if (!v?.esApertura || club.esFilial) continue;
        let sobran = plantilla.length - C.PLANTILLA.minima - 2;
        for (const j of [...plantilla].sort((a, b) => a.valoracion - b.valoracion)) {
            if (j.clubPropietario) continue;
            const rol = estatus(j, plantilla);
            const cedible = j.edad <= 22 && ['promesa', 'reserva'].includes(rol);
            const transferible = !cedible && sobran > 0 && rol === 'reserva';
            if (transferible) sobran--;
            if (!!j.mercado?.cedible !== cedible || !!j.mercado?.transferible !== transferible) {
                await actualizar(ctx, j, { 'mercado.cedible': cedible, 'mercado.transferible': transferible });
            }
        }
    }
}

/** Mensual: el valor de mercado converge suavemente hacia el calculado. */
async function revalorizar(ctx) {
    const a = C.VALOR.suavizado;
    const ops = [];
    for (const j of ctx.jugadores.values()) {
        const nuevo = valorDeMercado(j, { fecha: ctx.fecha, repLiga: ctx.repLiga(ctx.propietario(j)) });
        j.valorMercado = redondear(j.valorMercado ? j.valorMercado * (1 - a) + nuevo * a : nuevo);
        ops.push({ updateOne: { filter: { _id: j._id }, update: { $set: { valorMercado: j.valorMercado } } } });
    }
    if (ops.length) await Jugador.bulkWrite(ops);
}

module.exports = { ofertar, ofertarAlUsuario, gestionarPlantillas, revalorizar, crearOferta };
