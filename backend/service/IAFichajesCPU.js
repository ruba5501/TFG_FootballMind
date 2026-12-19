const Negociacion = require('../models/negociacion');
const { crearContexto } = require('./fichajes/contexto');
const { ventana } = require('./fichajes/calendario');
const ejecucion = require('./fichajes/ejecucion');
const negociaciones = require('./fichajes/negociaciones');
const mercado = require('./fichajes/mercadoCPU');
const usuario = require('./fichajes/usuario');
const finanzas = require('./finanzas');
const { gestionarSalidas } = require('./operacionSalida');
const { str, sumarDias } = require('./fichajes/utils');

/**
 * Orquestador del mercado. Llamar UNA vez por día de juego (nunca en paralelo para la misma partida).
 */
class IAFichajesCPU {

    static async procesarAccionesCPU(partidaId, fechaActual, clubUsuarioId) {
        if (!clubUsuarioId) return;
        const fecha = new Date(fechaActual);
        const idPartida = str(partidaId);
        const dia = fecha.getDate();

        // 0. Liquidación mensual. ANTES del contexto, para que el mercado vea la caja ya actualizada
        await this.sinBloquear('finanzas', () => finanzas.procesarMes(idPartida, fecha, str(clubUsuarioId)));
        await this.sinBloquear('premios de liga', () => finanzas.premiarLigas(idPartida));
        const ctx = await crearContexto(idPartida, fecha, clubUsuarioId);

        // 1. Pagos, fin de cesiones, acuerdos a futuro y contratos expirados
        await ejecucion.procesarVencimientos(ctx);

        // 2. Valores y plantillas
        if (dia === 1) await mercado.revalorizar(ctx);
        if (dia === 1 || dia === 15) await mercado.gestionarPlantillas(ctx);

        // 3. Respuestas pendientes
        await negociaciones.caducarPendientesUsuario(ctx);
        await negociaciones.responderContraofertasUsuario(ctx);
        await negociaciones.responderVendedores(ctx);
        await negociaciones.decidirJugadores(ctx);
        await negociaciones.decidirRenovaciones(ctx);
        await this.procesarDecisionesEmpleados(idPartida, fecha);

        // 4. Nuevos movimientos
        const v = ventana(fecha);
        if (v || dia % 3 === 0) {
            await mercado.ofertar(ctx);
            await mercado.ofertarAlUsuario(ctx);
        }

        // 5. Cierre de ventana: caducan las operaciones sin cerrar
        if (v && v.diasRestantes === 0) await this.cerrarMercado(ctx);
        // 6. Operación salida: solo con ventana abierta (el último día caducarían al instante)
        if (v && v.diasRestantes > 0) {
            await this.sinBloquear('operación salida', () => gestionarSalidas(ctx));
        }
        if (dia === 1) await this.purgarHistorial(idPartida, fecha);
    }

    /** Un fallo en los módulos nuevos se registra, pero no detiene el avance del día. */
    static async sinBloquear(nombre, tarea) {
        try {
            await tarea();
        } catch (error) {
            console.error(`Error en ${nombre}:`, error);
        }
    }

    static async cerrarMercado(ctx) {
        for (const n of ctx.negs) {
            if (!n.finalizada && n.estadoTraspaso !== 'acordado' && ['traspaso', 'cesion'].includes(n.tipoOferta)) {
                await ejecucion.cerrar(ctx, n, 'cancelado', 'Cierre del mercado');
            }
        }
    }

    static async purgarHistorial(partidaId, fecha) {
        await Negociacion.deleteMany({ partidaId, finalizada: true, ultimaModificacion: { $lt: sumarDias(fecha, -400) } });
    }

    /** Mismo comportamiento que tenías para negociaciones con empleados. */
    static async procesarDecisionesEmpleados(partidaId, fecha) {
        const lista = await Negociacion.find({
            partidaId, tipoObjetivo: 'Empleado', estadoTraspaso: 'esperando_jugador',
            fechaDecisionJugador: { $lte: fecha }, finalizada: false
        }).lean();
        for (const n of lista) {
            await Negociacion.updateOne({ _id: n._id }, {
                $set: { estadoContrato: Math.random() < 0.7 ? 'aceptado' : 'rechazado', finalizada: true, ultimaModificacion: fecha }
            });
        }
    }

    // ---------- Compatibilidad con tu código anterior ----------
    static async ejecutarTraspasoEfectivo(neg, fechaActual, clubUsuarioId = null) {
        const ctx = await crearContexto(str(neg.partidaId), new Date(fechaActual), clubUsuarioId);
        const actual = ctx.negs.find(n => str(n._id) === str(neg._id));
        return actual ? ejecucion.ejecutar(ctx, actual) : false;
    }

    static async procesarRetornoCedidos(partidaId, fechaActual, clubUsuarioId = null) {
        const ctx = await crearContexto(str(partidaId), new Date(fechaActual || Date.now()), clubUsuarioId);
        await ejecucion.procesarVencimientos(ctx);
    }
}

// API para tus controladores: IAFichajesCPU.usuario.enviarOferta(...), etc.
IAFichajesCPU.usuario = usuario;

module.exports = IAFichajesCPU;
