// Economía y gestión financiera del club. Las reglas del modelo están en service/economiaClub.js.
const express = require('express');
const economiaRouter = express.Router();
const partidasDAO = require('../daos/partidasDAO');
const Club = require('../models/club');
const finanzas = require('../service/finanzas');
const E = require('../service/economiaClub');
const { efectosFinanciero, deportivoDe } = require('../service/staff');
const { requireLogin } = require('../middleware/autenticacion');

const regla = mensaje => { const e = new Error(mensaje); e.esReglaDeMercado = true; return e; };

/** Errores de reglas -> 400 con mensaje; el resto -> 500 y log. */
const ruta = manejador => async (req, res) => {
    try {
        await manejador(req, res);
    } catch (error) {
        if (error.esReglaDeMercado) return res.status(400).json({ success: false, mensaje: error.message });
        console.error(`Error en ${req.originalUrl}:`, error);
        res.status(500).json({ success: false, mensaje: 'Error interno del servidor' });
    }
};

/** Partida y club salen de la sesión: nadie puede tocar las cuentas de otro club. */
async function contexto(req) {
    if (!req.session.partidaId) throw regla('No hay partida activa');
    const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
    const club = await Club.findOne({ _id: partida.clubSeleccionado._id, partidaId: partida._id }).lean();
    if (!club) throw regla('Club no encontrado');
    return { partida, club, fecha: partida.fechaActual };
}

const entero = (v, min, max, nombre) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw regla(`${nombre} no válido`);
    return n;
};
const importe = v => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n <= 0) throw regla('Importe no válido');
    return n;
};

// ---------------- Panel ----------------
economiaRouter.get('/economia', requireLogin, async (req, res) => {
    try {
        const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
        const datos = await finanzas.panel(partida._id, partida.clubSeleccionado._id, partida.fechaActual);
        res.render('economia', { partida, user: req.user, datos });
    } catch (error) {
        console.error(error);
        res.redirect('/inicioJuego/' + req.session.partidaId);
    }
});

// ---------------- Entradas y merchandising ----------------
// body: { entradas?: 1-5, merchandising?: 1-5 }. Cada tarifa solo puede cambiarse cada 3 meses.
economiaRouter.post('/economia/tarifas', requireLogin, ruta(async (req, res) => {
    const { club, fecha } = await contexto(req);
    const $set = {}, mes = E.claveMes(fecha);
    for (const tipo of ['entradas', 'merchandising']) {
        if (req.body[tipo] === undefined) continue;
        const nivel = entero(req.body[tipo], 1, 5, 'Nivel de precio');
        if (nivel === E.nivelTarifa(club, tipo)) continue;
        const ultimo = club.finanzas?.tarifas?.cambio?.[tipo];
        const faltan = ultimo ? E.CFG.ENFRIAMIENTO_TARIFAS - E.mesesEntre(ultimo, mes) : 0;
        if (faltan > 0) throw regla(`Los precios de ${tipo} no pueden volver a cambiarse hasta dentro de ${faltan} mes(es)`);
        $set[`finanzas.tarifas.${tipo}`] = nivel;
        $set[`finanzas.tarifas.cambio.${tipo}`] = mes;
    }
    if (!Object.keys($set).length) throw regla('No has cambiado ningún precio');
    await Club.updateOne({ _id: club._id }, { $set });
    res.json({ success: true, mensaje: 'Precios actualizados. La afición tardará unos meses en reaccionar.' });
}));

// ---------------- Instalaciones ----------------
// body: { area: 'entrenamiento'|'cantera'|'estadio', nivel: 0-3 }  (0 recorte, 1 mínimo, 2 mejora, 3 intensiva)
economiaRouter.post('/economia/inversion', requireLogin, ruta(async (req, res) => {
    const { club } = await contexto(req);
    const area = req.body.area;
    if (!E.AREAS.includes(area)) throw regla('Instalación no válida');
    const nivel = entero(req.body.nivel, 0, 3, 'Nivel de inversión');
    if (nivel >= 2 && (club.infraestructuras?.[area] || 1) >= 5) throw regla('Esa instalación ya está al máximo');
    await Club.updateOne({ _id: club._id }, { $set: { [`finanzas.inversion.${area}`]: nivel } });
    res.json({ success: true, mensaje: `Inversión en ${area}: ${E.INVERSION.nombres[nivel]}.` });
}));

// ---------------- Patrocinio ----------------
// body: { ofertaId }. La oferta se busca en las que generó el servidor: nunca se fían importes del cliente.
economiaRouter.post('/economia/patrocinio/firmar', requireLogin, ruta(async (req, res) => {
    const { club, fecha } = await contexto(req);
    const lista = club.finanzas?.ofertasPatrocinio?.temporada === E.temporadaDe(fecha) ? club.finanzas.ofertasPatrocinio.lista || [] : [];
    const oferta = lista.find(o => o.id === req.body.ofertaId);
    if (!oferta) throw regla('Esa oferta ya no está disponible');
    if (!E.puedeFirmar(club, oferta.ranura, fecha)) throw regla('Ya tienes un contrato en vigor en esa ranura');

    const r = await Club.updateOne(
        { _id: club._id, 'finanzas.ofertasPatrocinio.lista.id': oferta.id },
        { $set: { [`finanzas.patrocinio.${oferta.ranura}`]: E.contratoDesdeOferta(oferta, fecha) },
          $pull: { 'finanzas.ofertasPatrocinio.lista': { ranura: oferta.ranura } } });
    if (!r.modifiedCount) throw regla('Esa oferta ya no está disponible');
    res.json({ success: true, mensaje: `Contrato firmado con ${oferta.patrocinador}.` });
}));

// ---------------- Deuda ----------------
// body: { importe }. Deja siempre un colchón de 3 meses de gasto en caja.
economiaRouter.post('/economia/deuda/amortizar', requireLogin, ruta(async (req, res) => {
    const { partida, club, fecha } = await contexto(req);
    const cantidad = importe(req.body.importe);
    const d = (await finanzas.panel(partida._id, club._id, fecha)).deuda;
    if (cantidad > (club.deuda || 0)) throw regla('No debes tanto');
    if (cantidad > d.maxAmortizar) throw regla('Debes conservar en caja, al menos, tres meses de gastos');
    const r = await Club.updateOne(
        { _id: club._id, deuda: { $gte: cantidad }, presupuestoTraspasos: { $gte: cantidad } },
        { $inc: { deuda: -cantidad, presupuestoTraspasos: -cantidad } });
    if (!r.modifiedCount) throw regla('La operación ya no es posible');
    res.json({ success: true, mensaje: 'Deuda amortizada.' });
}));

// ---------------- Fichajes <-> Salarios ----------------
// body: { desde: 'traspasos'|'salarios', importe }. Siempre pierde una comisión (menor con buen Director Deportivo).
economiaRouter.post('/economia/transferir', requireLogin, ruta(async (req, res) => {
    const { partida, club, fecha } = await contexto(req);
    const plan = E.planTransferencia({
        club, desde: req.body.desde, importe: importe(req.body.importe), ef: await deportivoDe(partida._id, club._id),
        totalBase: E.suma(finanzas.baseDe(club, 0)), temporada: E.temporadaDe(fecha)
    });
    if (plan.error) throw regla(plan.error);

    const origen = req.body.desde === 'traspasos' ? 'presupuestoTraspasos' : 'presupuestoSalarios';
    const cantidad = -plan.inc[origen];
    const update = { $inc: plan.inc };
    if (plan.reasignar) update.$set = { 'finanzas.reasignado': { temporada: E.temporadaDe(fecha),
        importe: (club.finanzas?.reasignado?.temporada === E.temporadaDe(fecha) ? club.finanzas.reasignado.importe || 0 : 0) + plan.reasignar } };
    const r = await Club.updateOne({ _id: club._id, [origen]: { $gte: cantidad } }, update);
    if (!r.modifiedCount) throw regla('La operación ya no es posible');
    res.json({ success: true, mensaje: `Transferido. Comisión aplicada: ${Math.round(plan.comision * 100)} %.` });
}));

module.exports = economiaRouter;
