/**
 * Seeder de clubes (refactorizado).
 *
 * Misma firma que antes:  cargarClubes(partidaId, estadios, competiciones, nombrePartida)
 * Devuelve los clubes insertados.
 *
 * Qué cambia respecto a la versión anterior:
 *  1. Valida TODO antes de insertar nada y falla con la lista completa de problemas
 *     (antes: estadio inexistente -> null, competición inexistente -> descartada, en silencio).
 *  2. Pre-genera los _id de Mongo: los clubes se insertan UNA vez con clubMatriz, estadio,
 *     competiciones y rivalidades ya resueltos (antes: insertMany + 2ª pasada de bulkWrite).
 *  3. Resuelve las relaciones entre clubes por `id` estable (slug), no por nombre.
 *  4. Una sola operación por competición ($addToSet + $each) en vez de una por cada club×competición.
 *  5. Si algo falla después de insertar, deshace los clubes de ESTA carga (best-effort, sin transacciones).
 *  6. Lee el disco una sola vez por proceso (caché) y admite inyección de dependencias para tests.
 *
 * Opciones (5º parámetro, todas opcionales):
 *   dir:      carpeta con clubes.json, clubes_extras.json y ligas.json (def.: ../../base_datos)
 *   estricto: true (def.) = cualquier referencia rota aborta la carga.
 *             false = estadio/competición inexistente -> aviso y se omite (comportamiento antiguo)
 *   lote:     tamaño de lote del insertMany (def.: 1000; el dataset actual cabe en una sola inserción)
 *   deps:     { Club, Competicion, mongoose }  (para tests; por defecto los reales)
 */
const path = require('path');
const { cargarDataset, validarClubes, validarReferencias } = require('./cargarDataset');

const DIR_DEFECTO = path.join(__dirname, '../../dist');

async function cargarClubes(partidaId, estadios, competiciones, nombrePartida, opciones = {}) {
    const { dir = DIR_DEFECTO, estricto = true, lote = 1000, deps = {} } = opciones;
    const Club = deps.Club || require('../models/club');
    const Competicion = deps.Competicion || require('../models/competicion');
    const { Types } = deps.mongoose || require('mongoose');

    // 1. Dataset (con caché) y mapas de lo que ya existe en la partida
    const { clubes, extras, ligas } = cargarDataset(dir);
    const todos = [...clubes, ...extras];
    const ligaPorId = new Map(ligas.map((l) => [l.id, l]));
    const estadioPorNombre = new Map(estadios.map((e) => [e.nombre, e._id]));
    const compPorNombre = new Map(competiciones.map((c) => [c.nombre, c._id]));

    // 2. Validación previa: nada se inserta si el dataset es incoherente
    const avisos = [];
    const errores = validarClubes(todos, ligas);
    const refs = validarReferencias(todos, ligas, estadioPorNombre, compPorNombre);
    (estricto ? errores : avisos).push(...refs);
    if (errores.length) {
        throw new Error(`Dataset de clubes inválido (${errores.length} problemas):\n` + errores.map((e) => ' - ' + e).join('\n'));
    }

    // 3. Pre-generar _id y resolver relaciones en memoria
    const idPorSlug = new Map(todos.map((c) => [c.id, new Types.ObjectId()]));
    const slugPorNombre = new Map(todos.map((c) => [c.nombre, c.id]));
    const clubesPorCompeticion = new Map(); // compId(string) -> { id, clubes: [ObjectId] }

    const docs = todos.map((origen) => {
        const { id: slug, estadio, competiciones: nombresComp = [], clubMatriz, rivalidades = [], ligaId, ...resto } = structuredClone(origen);
        const _id = idPorSlug.get(slug);

        const compIds = nombresComp.map((n) => compPorNombre.get(n)).filter(Boolean);
        compIds.forEach((cid) => {
            const k = String(cid);
            if (!clubesPorCompeticion.has(k)) clubesPorCompeticion.set(k, { id: cid, clubes: [] });
            clubesPorCompeticion.get(k).clubes.push(_id);
        });

        const liga = ligaId ? compPorNombre.get(ligaPorId.get(ligaId).nombre) || null : null;

        return {
            ...resto,
            _id,
            slug,
            partidaId,
            ligaId: ligaId || null,
            liga,
            estadio: estadioPorNombre.get(estadio) || null,
            competiciones: compIds,
            clubMatriz: clubMatriz ? idPorSlug.get(slugPorNombre.get(clubMatriz)) || null : null,
            rivalidades: rivalidades.map((r) => ({ club: idPorSlug.get(r.club), intensidad: r.intensidad })),
            statsTemporada: compIds.map((competicionId) => ({
                competicionId, pj: 0, pg: 0, pe: 0, pp: 0, gf: 0, gc: 0, puntos: 0, eliminado: false,
            })),
        };
    });

    // 4. Inserción en lotes + vinculación con competiciones
    const insertados = [];
    try {
        for (let i = 0; i < docs.length; i += lote) {
            insertados.push(...(await Club.insertMany(docs.slice(i, i + lote))));
        }
        const ops = [...clubesPorCompeticion.values()].map(({ id, clubes: ids }) => ({
            updateOne: { filter: { _id: id }, update: { $addToSet: { clubes: { $each: ids } } } },
        }));
        if (ops.length) await Competicion.bulkWrite(ops);
    } catch (err) {
        // Sin transacciones (requieren replica set): deshacer lo de ESTA carga, best-effort
        const idsClubes = docs.map((d) => d._id);
        const idsComps = [...clubesPorCompeticion.values()].map((c) => c.id);
        try {
            await Club.deleteMany({ partidaId, _id: { $in: idsClubes } });
            if (idsComps.length) await Competicion.updateMany({ _id: { $in: idsComps } }, { $pull: { clubes: { $in: idsClubes } } });
        } catch (e2) {
            console.error('No se pudo deshacer la carga parcial de clubes:', e2.message);
        }
        console.error(`Error cargando clubes para "${nombrePartida}" (carga revertida):`, err.message);
        throw err;
    }

    // 5. Resumen
    avisos.forEach((a) => console.warn('  aviso: ' + a));
    const conLiga = docs.filter((d) => d.ligaId).length;
    console.log(`Clubes: ${insertados.length} creados para "${nombrePartida}" ` +
        `(${conLiga} en liga, ${docs.length - conLiga} extras sin liga, ${clubesPorCompeticion.size} competiciones vinculadas).`);
    return insertados;
}

module.exports = cargarClubes;
module.exports.cargarDataset = cargarDataset;
