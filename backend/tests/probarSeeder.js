/**
 * Pruebas del seeder SIN base de datos real (modelos simulados en memoria).
 *
 * Uso: node tests/probarSeeder.js [dirDatos=./dist] [dirDatosV2=./datos_v2]
 * Requiere `mongoose` instalado (ObjectId y validación del modelo real models/club.js).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const mongoose = require('mongoose');
const cargarClubes = require('../service/cargarClubes');

const DIST = path.resolve(process.argv[2] || './dist');
const V2 = path.resolve(process.argv[3] || './datos_v2');
const { Types } = mongoose;
const pid = () => new Types.ObjectId();
// Nº de clubes que contiene el dataset (los tests no dependen de un número fijo)
const TOTAL = ['clubes.json', 'clubes_extras.json'].reduce((n, f) => n + JSON.parse(fs.readFileSync(path.join(DIST, f), 'utf8')).length, 0);

// Carpeta temporal que imita base_datos/
function prepararDir(modificar) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'base_datos-'));
    for (const f of ['clubes.json', 'clubes_extras.json']) fs.copyFileSync(path.join(DIST, f), path.join(dir, f));
    fs.copyFileSync(path.join(V2, 'ligas.json'), path.join(dir, 'ligas.json'));
    if (modificar) modificar(dir);
    return dir;
}
const editar = (dir, f, fn) => {
    const p = path.join(dir, f);
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    fn(d); fs.writeFileSync(p, JSON.stringify(d));
};

// Modelos simulados + estadios/competiciones "ya insertados" como los dejaría la partida
function entorno() {
    const estadios = JSON.parse(fs.readFileSync(path.join(V2, 'estadios.json'), 'utf8')).map((e) => ({ ...e, _id: new Types.ObjectId() }));
    const competiciones = JSON.parse(fs.readFileSync(path.join(V2, 'competiciones.json'), 'utf8')).map((c) => ({ nombre: c.nombre, _id: new Types.ObjectId(), clubes: [] }));
    const db = { clubes: [], ops: [], llamadasInsert: 0, deletes: 0, pulls: 0 };
    const Club = {
        insertMany: async (docs) => { db.llamadasInsert++; db.clubes.push(...docs); return docs; },
        deleteMany: async (f) => { db.deletes++; const set = new Set(f._id.$in.map(String)); db.clubes = db.clubes.filter((c) => !set.has(String(c._id))); },
    };
    const Competicion = {
        bulkWrite: async (ops) => { db.ops.push(...ops); if (db.fallarBulk) throw new Error('fallo simulado en bulkWrite'); },
        updateMany: async () => { db.pulls++; },
    };
    return { estadios, competiciones, db, deps: { Club, Competicion, mongoose } };
}

let pasadas = 0;
async function prueba(nombre, fn) {
    try { await fn(); pasadas++; console.log(`  ✓ ${nombre}`); }
    catch (e) { console.error(`  ✗ ${nombre}\n    ${e.message.split('\n').slice(0, 6).join('\n    ')}`); process.exitCode = 1; }
}
const silencio = async (fn) => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; try { return await fn(); } finally { console.log = l; console.warn = w; console.error = e; } };

(async () => {
    console.log('Pruebas del seeder');

    await prueba('carga completa: todos los clubes del dataset en una sola inserción', async () => {
        const dir = prepararDir(); const { estadios, competiciones, db, deps } = entorno();
        const PID = pid();
        const res = await silencio(() => cargarClubes(PID, estadios, competiciones, 'P1', { dir, deps }));
        assert.strictEqual(res.length, TOTAL);
        assert.strictEqual(db.llamadasInsert, Math.ceil(TOTAL / 1000), 'una inserción por lote de 1000 y ninguna 2ª pasada de actualización');
        // Con las canteras virtuales el dataset puede superar 1000 clubes: entonces varias inserciones son lo esperado (ya comprobado arriba)
        if (TOTAL <= 1000) assert.strictEqual(db.llamadasInsert, 1, `el dataset (${TOTAL} clubes) debería caber en una sola inserción`);
        assert(db.clubes.every((c) => String(c.partidaId) === String(PID)));
    });

    await prueba('relaciones resueltas en la misma inserción (matriz, estadio, liga, rivalidades)', async () => {
        const dir = prepararDir(); const { estadios, competiciones, db, deps } = entorno();
        await silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps }));
        const porSlug = new Map(db.clubes.map((c) => [c.slug, c]));
        const filial = db.clubes.find((c) => c.esFilial);
        assert(filial.clubMatriz, 'la filial debe tener matriz');
        assert(db.clubes.some((c) => String(c._id) === String(filial.clubMatriz)), 'la matriz debe ser un club insertado');
        const rm = porSlug.get('real-madrid');
        assert(rm.estadio, 'estadio resuelto');
        assert(rm.liga, 'liga resuelta como ObjectId de la competición');
        assert.strictEqual(rm.ligaId, 'esp-1');
        assert(rm.rivalidades.length > 0 && rm.rivalidades.every((r) => r.club instanceof Types.ObjectId));
        assert(rm.statsTemporada.length === rm.competiciones.length && rm.statsTemporada.length > 0);
        assert(db.clubes.every((c) => c.id === undefined), 'no debe quedar un campo "id" que choque con el virtual de Mongoose');
    });

    await prueba('canteras: todo club no filial tiene cantera (filial real o virtual) y las virtuales no compiten', async () => {
        const dir = prepararDir(); const { estadios, competiciones, db, deps } = entorno();
        await silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps }));
        const filialesDe = new Map();
        db.clubes.filter((c) => c.esFilial).forEach((f) => {
            assert(f.clubMatriz, `${f.nombre}: la filial/cantera no tiene matriz resuelta`);
            const k = String(f.clubMatriz); filialesDe.set(k, [...(filialesDe.get(k) || []), f]);
        });
        const sinCantera = [], duplicadas = [];
        for (const m of db.clubes.filter((c) => !c.esFilial)) {
            const fs_ = filialesDe.get(String(m._id)) || [];
            if (!fs_.length) sinCantera.push(m.nombre);
            if (fs_.some((f) => f.esCanteraVirtual) && fs_.length > 1) duplicadas.push(m.nombre);   // virtual SOLO si no hay filial real
        }
        assert.strictEqual(sinCantera.length, 0, 'clubes sin cantera: ' + sinCantera.slice(0, 5).join(', '));
        assert.strictEqual(duplicadas.length, 0, 'clubes con cantera virtual Y filial real: ' + duplicadas.slice(0, 5).join(', '));
        const virtuales = db.clubes.filter((c) => c.esCanteraVirtual);
        assert(virtuales.length > 0, 'esperaba al menos una cantera virtual');
        assert(virtuales.every((c) => c.esFilial && !c.ligaId && !c.liga && c.competiciones.length === 0 && c.statsTemporada.length === 0), 'las canteras virtuales no deben tener liga ni competiciones');
    });

    await prueba('vinculación con competiciones: 1 operación por competición, sin duplicar', async () => {
        const dir = prepararDir(); const { estadios, competiciones, db, deps } = entorno();
        await silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps }));
        const ids = db.ops.map((o) => String(o.updateOne.filter._id));
        assert.strictEqual(new Set(ids).size, ids.length, 'una sola operación por competición');
        const liga = competiciones.find((c) => c.nombre === 'LaLiga EA Sports');
        const op = db.ops.find((o) => String(o.updateOne.filter._id) === String(liga._id));
        assert.strictEqual(op.updateOne.update.$addToSet.clubes.$each.length, 20, 'LaLiga debe vincular 20 clubes');
    });

    await prueba('cada liga del dataset vincula EXACTAMENTE sus plazas (ligas.json) y su orden de rangos es 1..N', async () => {
        const dir = prepararDir(); const { estadios, competiciones, db, deps } = entorno();
        await silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps }));
        const ligas = JSON.parse(fs.readFileSync(path.join(V2, 'ligas.json'), 'utf8')).ligas.filter((l) => l.estado !== 'pendiente');
        assert(ligas.length >= 22, 'esperaba al menos 22 ligas, hay ' + ligas.length);
        for (const l of ligas) {
            const comp = competiciones.find((c) => c.nombre === l.nombre);
            const op = db.ops.find((o) => String(o.updateOne.filter._id) === String(comp._id));
            assert.strictEqual(op.updateOne.update.$addToSet.clubes.$each.length, l.equipos, `${l.id}: ${l.equipos} plazas`);
            const rangos = db.clubes.filter((c) => c.ligaId === l.id && !c.esFilial).map((c) => c.rangoLiga).sort((a, b) => a - b);
            assert.deepStrictEqual(rangos, Array.from({ length: rangos.length }, (_, i) => i + 1), `${l.id}: rangos sin huecos`);
        }
    });

    await prueba('dataset roto (estadio inexistente) -> falla ANTES de insertar nada', async () => {
        const dir = prepararDir((d) => editar(d, 'clubes.json', (cl) => { cl[0].estadio = 'Estadio Fantasma'; }));
        const { estadios, competiciones, db, deps } = entorno();
        await assert.rejects(() => silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps })), /Estadio Fantasma/);
        assert.strictEqual(db.clubes.length, 0); assert.strictEqual(db.llamadasInsert, 0);
    });

    await prueba('referencias rotas del dataset (matriz y rivalidad inexistentes) se listan todas juntas', async () => {
        const dir = prepararDir((d) => editar(d, 'clubes.json', (cl) => {
            cl.find((c) => c.esFilial).clubMatriz = 'Club Que No Existe';
            cl[1].rivalidades = [{ club: 'id-que-no-existe', intensidad: 3 }];
        }));
        const { estadios, competiciones, deps } = entorno();
        await assert.rejects(() => silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps })),
            (e) => /Club Que No Existe/.test(e.message) && /id-que-no-existe/.test(e.message));
    });

    await prueba('NaN en un presupuesto se detecta', async () => {
        const dir = prepararDir((d) => editar(d, 'clubes.json', (cl) => { cl[0].presupuestoTraspasos = null; }));
        const { estadios, competiciones, deps } = entorno();
        await assert.rejects(() => silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps })), /presupuestoTraspasos/);
    });

    await prueba('modo no estricto: referencia rota -> aviso y se omite (comportamiento antiguo)', async () => {
        const dir = prepararDir((d) => editar(d, 'clubes.json', (cl) => { cl[0].estadio = 'Estadio Fantasma'; }));
        const { estadios, competiciones, db, deps } = entorno();
        await silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps, estricto: false }));
        assert.strictEqual(db.clubes[0].estadio, null); assert.strictEqual(db.clubes.length, TOTAL);
    });

    await prueba('fallo en bulkWrite -> rollback de los clubes de esta carga', async () => {
        const dir = prepararDir(); const { estadios, competiciones, db, deps } = entorno();
        db.fallarBulk = true;
        await assert.rejects(() => silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps })), /fallo simulado/);
        assert.strictEqual(db.clubes.length, 0, 'no debe quedar ningún club'); assert.strictEqual(db.deletes, 1); assert.strictEqual(db.pulls, 1);
    });

    await prueba('inserción por lotes (lote=100)', async () => {
        const dir = prepararDir(); const { estadios, competiciones, db, deps } = entorno();
        await silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps, lote: 100 }));
        assert.strictEqual(db.llamadasInsert, Math.ceil(TOTAL / 100)); assert.strictEqual(db.clubes.length, TOTAL);
    });

    await prueba('modelo REAL (models/club.js): todos los documentos validan y NINGÚN campo se descarta', async () => {
        const ClubReal = require('../models/club');
        const dir = prepararDir(); const { estadios, competiciones, deps } = entorno();
        const docs = [];
        deps.Club.insertMany = async (d) => { docs.push(...d); return d; };
        await silencio(() => cargarClubes(pid(), estadios, competiciones, 'P', { dir, deps }));

        // Rutas del documento que el esquema no conoce (Mongoose strict las descartaría en silencio)
        const perdidas = new Set();
        const esObjetoPlano = (v) => v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Types.ObjectId) && !(v instanceof Date);
        const revisar = (obj, prefijo) => Object.entries(obj).forEach(([k, v]) => {
            const ruta = prefijo ? `${prefijo}.${k}` : k;
            if (ruta === '_id') return;
            if (ClubReal.schema.pathType(ruta) === 'adhocOrUndefined') { perdidas.add(ruta); return; }
            if (esObjetoPlano(v)) revisar(v, ruta);
        });
        docs.forEach((d) => revisar(d, ''));
        assert.strictEqual(perdidas.size, 0, 'campos que el esquema descartaría: ' + [...perdidas].join(', '));

        for (const d of docs) await new ClubReal(d).validate();   // enums, min/max, required, ObjectId
        const rm = new ClubReal(docs.find((d) => d.slug === 'real-madrid')).toObject();
        assert(rm.aficion.socios > 0 && rm.ingresos.patrocinio > 0 && rm.infraestructuras.estadio >= 1, 'campos nuevos conservados');
        assert(rm.rivalidades.length > 0 && rm.propiedad === 'socios' && rm.expectativas.posicionEsperada === 1);
        assert(['TIKI-TAKA', 'CONTRAATAQUE', 'AUTOBÚS', 'BALÓN LARGO', 'PRESIÓN ALTA', 'JUEGO POR BANDAS', 'PONER CENTROS', 'ESTÁNDAR'].includes(rm.tactica.estiloJuego));
    });

    await prueba('dos partidas seguidas no se contaminan entre sí', async () => {
        const dir = prepararDir(); const a = entorno(); const b = entorno();
        const A = pid(), Bp = pid();
        await silencio(() => cargarClubes(A, a.estadios, a.competiciones, 'A', { dir, deps: a.deps }));
        await silencio(() => cargarClubes(Bp, b.estadios, b.competiciones, 'B', { dir, deps: b.deps }));
        assert(a.db.clubes.every((c) => String(c.partidaId) === String(A)) && b.db.clubes.every((c) => String(c.partidaId) === String(Bp)));
        const ids = new Set([...a.db.clubes, ...b.db.clubes].map((c) => String(c._id)));
        assert.strictEqual(ids.size, TOTAL * 2, 'los _id no se repiten entre partidas');
    });

    console.log(`\n${pasadas} pruebas OK${process.exitCode ? ' (HAY FALLOS)' : ''}`);
})();
