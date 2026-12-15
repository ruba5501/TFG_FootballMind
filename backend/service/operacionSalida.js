// El Director Deportivo busca destino a los "descartes delegados". Las ofertas entran como
// negociaciones recibidas: se aceptan, rechazan, contraofertan y caducan como las demás.
const Negociacion = require('../models/negociacion');
const { actualizar } = require('./fichajes/ejecucion');
const { modalidadPara } = require('./fichajes/negociaciones');
const { valorActual } = require('./fichajes/traspaso');
const { nivelEsperado, necesidades, lineaDe } = require('./fichajes/plantilla');
const { mesesHasta } = require('./fichajes/calendario');
const { str, elegir, redondear, sumarDias } = require('./fichajes/utils');
const { lerp } = require('./staff');

const DIAS_ENTRE_GESTIONES = 7;
const MAX_OFERTAS_ABIERTAS = 2;

async function gestionarSalidas(ctx, azar = Math.random) {
    const ef = ctx.direccion(ctx.idUsuario);
    if (!ef.hayDirector) return 0;
    const clubes = [...ctx.clubes.values()].filter(c => !c.esFilial && !c.esCanteraVirtual && str(c._id) !== ctx.idUsuario);
    let creadas = 0;

    for (const j of ctx.plantilla(ctx.idUsuario)) {
        const modo = j.mercado?.descarteDelegado;
        const ultima = j.mercado?.ultimaGestion;
        if (!modo || j.clubPropietario || (ultima && (ctx.fecha - new Date(ultima)) / 864e5 < DIAS_ENTRE_GESTIONES)) continue;
        await actualizar(ctx, j, { 'mercado.ultimaGestion': ctx.fecha });

        const abiertas = ctx.negs.filter(n => !n.finalizada && str(n.objetivoId) === str(j._id));
        if (abiertas.length >= MAX_OFERTAS_ABIERTAS || abiertas.some(n => n.estadoTraspaso !== 'negociando')) continue;
        if (azar() > lerp(0.3, 0.75, ef.habilidad)) continue;

        const cesion = modo === 'cesion' || (modo === 'cualquiera' && j.edad <= 23);
        // A 6 meses o menos solo cabe precontrato; una cesión exige al menos un año de contrato
        if (modalidadPara(ctx, j, null) !== 'traspaso' || (cesion && mesesHasta(ctx.fecha, j.finContrato) < 12)) continue;

        const porcentajeSueldo = Math.round(lerp(40, 90, ef.habilidad));
        const clausula = j.mercado?.clausulaRescision || 0;
        let precio = redondear(valorActual(ctx, j) * lerp(0.8, 1.05, ef.habilidad) * lerp(0.92, 1.05, azar()));
        // Por debajo de la cláusula: si la igualara, no podrías rechazar la oferta
        if (clausula > 0) precio = Math.min(precio, Math.floor(clausula * 0.99));
        const sueldo = (j.salario || 0) * (cesion ? porcentajeSueldo / 100 : 1);
        const margen = cesion ? 15 : 6;

        const validos = clubes.filter(c => {
            const nivel = nivelEsperado(c), fin = ctx.finanzas(c._id);
            return j.valoracion >= nivel - 5 && j.valoracion <= nivel + margen + 6
                && fin.margenSalarial >= sueldo && (cesion || fin.caja >= precio)
                && !abiertas.some(n => str(n.clubEmisor) === str(c._id));
        });
        if (!validos.length || (!cesion && precio <= 0)) continue;
        // Primero quien de verdad necesita esa posición
        const necesitados = validos.filter(c => necesidades(c, ctx.plantilla(c._id)).some(n => n.linea === lineaDe(j)));

        try {
            const doc = await Negociacion.create({
                partidaId: ctx.partidaId, tipoObjetivo: 'Jugador', objetivoId: j._id,
                tipoOferta: cesion ? 'cesion' : 'traspaso',
                clubEmisor: elegir(necesitados.length ? necesitados : validos)._id, clubReceptor: j.clubActual,
                estadoTraspaso: 'negociando',
                // En las cesiones tu motor guarda en ofertaTraspaso el % de ficha
                ofertaTraspaso: cesion ? porcentajeSueldo : precio,
                ...(cesion ? { porcentajeSueldo } : { techoPuja: redondear(precio * 1.1) }),
                gestionadaPorDD: true, motivo: 'Gestión del Director Deportivo', leidaPorUsuario: false,
                fechaCreacion: ctx.fecha, ultimaModificacion: ctx.fecha, fechaRespuesta: sumarDias(ctx.fecha, 1)
            });
            ctx.negs.push(doc.toObject());
            creadas++;
        } catch (error) {
            if (error.code !== 11000) throw error;
        }
    }
    return creadas;
}

module.exports = { gestionarSalidas };
