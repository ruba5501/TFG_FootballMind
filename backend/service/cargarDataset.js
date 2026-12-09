/**
 * Lectura y validación del dataset de clubes (sin tocar la base de datos).
 *
 * Espera en `dir` (por defecto base_datos/): clubes.json, clubes_extras.json, ligas.json
 * (los genera `generarClubes.js` y los copia `publicarDatos.js`).
 */
const fs = require('fs');
const path = require('path');

const cache = new Map();
const leer = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));

/** Lee el dataset una sola vez por proceso (crear N partidas no relee el disco N veces). */
function cargarDataset(dir, { usarCache = true } = {}) {
    const clave = path.resolve(dir);
    if (usarCache && cache.has(clave)) return cache.get(clave);
    const data = {
        clubes: leer(dir, 'clubes.json'),
        extras: leer(dir, 'clubes_extras.json'),
        ligas: JSON.parse(fs.readFileSync(path.join(__dirname, '../../base_datos', 'ligas.json'), 'utf8')).ligas,
    };
    cache.set(clave, data);
    return data;
}

/** Comprobaciones que dependen SOLO de los datos. Devuelve una lista de errores (vacía = OK). */
function validarClubes(todos, ligas) {
    const errores = [];
    const slugs = new Set();
    const nombres = new Set();
    const ligaIds = new Set(ligas.map((l) => l.id));

    for (const c of todos) {
        if (!c.id) { errores.push(`"${c.nombre}": falta el campo id`); continue; }
        if (slugs.has(c.id)) errores.push(`id duplicado: ${c.id}`);
        if (nombres.has(c.nombre)) errores.push(`nombre duplicado: ${c.nombre}`);
        slugs.add(c.id); nombres.add(c.nombre);
    }
    for (const c of todos) {
        if (c.ligaId && !ligaIds.has(c.ligaId)) errores.push(`${c.nombre}: ligaId "${c.ligaId}" no existe en ligas.json`);
        if (c.esFilial && !nombres.has(c.clubMatriz)) errores.push(`${c.nombre}: clubMatriz "${c.clubMatriz}" no existe`);
        for (const r of c.rivalidades || []) {
            if (!slugs.has(r.club)) errores.push(`${c.nombre}: rivalidad con id inexistente "${r.club}"`);
        }
        for (const campo of ['presupuestoTraspasos', 'presupuestoSalarios', 'popularidad', 'reputacion']) {
            if (!Number.isFinite(c[campo])) errores.push(`${c.nombre}: ${campo} no es un número válido (${c[campo]})`);
        }
    }
    return errores;
}

/** Comprobaciones contra lo que YA existe en la base de datos de esta partida. */
function validarReferencias(todos, ligas, estadioPorNombre, compPorNombre) {
    const errores = [];
    const ligaPorId = new Map(ligas.map((l) => [l.id, l]));
    for (const c of todos) {
        if (!estadioPorNombre.has(c.estadio)) errores.push(`${c.nombre}: estadio "${c.estadio}" no existe en la partida`);
        for (const n of c.competiciones || []) {
            if (!compPorNombre.has(n)) errores.push(`${c.nombre}: competición "${n}" no existe en la partida`);
        }
        const liga = c.ligaId && ligaPorId.get(c.ligaId);
        if (liga && !compPorNombre.has(liga.nombre)) errores.push(`${c.nombre}: la liga "${liga.nombre}" no existe en la partida`);
    }
    return errores;
}

module.exports = { cargarDataset, validarClubes, validarReferencias };
