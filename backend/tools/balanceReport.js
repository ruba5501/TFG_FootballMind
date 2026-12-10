'use strict';
/**
 * Informe de balance SIN base de datos:  node tools/balanceReport.js [semilla]
 * Genera un mundo sintético y muestra distribuciones para ajustar config/balance.js antes de generar partidas reales.
 */
const { crearRng } = require('../lib/rngSemillaJugEmp');
const { generarPlantillaClub } = require('../generador/plantilla');
const { generarEmpleado } = require('../generador/empleado');
const { ordenarPlantilla } = require('../service/alineacion');
const { progresarUnAnio } = require('../service/progresion');
const { calcularOverall } = require('../config/posiciones');
const ROLES = require('../config/roles');

const FORM = {
  '4-4-2': ['POR', 'LD', 'DFC', 'DFC', 'LI', 'MD', 'MC', 'MC', 'MI', 'DC', 'DC'],
  '4-3-3': ['POR', 'LD', 'DFC', 'DFC', 'LI', 'MCD', 'MC', 'MC', 'ED', 'DC', 'EI'],
  '4-2-3-1': ['POR', 'LD', 'DFC', 'DFC', 'LI', 'MCD', 'MCD', 'MD', 'MCO', 'MI', 'DC'],
  '5-3-2': ['POR', 'CAD', 'DFC', 'DFC', 'DFC', 'CAI', 'MC', 'MC', 'MC', 'DC', 'DC']
};
const seed = process.argv[2] || 'balance';
const rngBase = crearRng(seed);
const fechaPartida = new Date(2026, 6, 1);
const nombresUsados = new Set();
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const pct = (n, d) => (d ? ((100 * n) / d).toFixed(1) + '%' : '-');
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
const M = (x) => (x >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : Math.round(x / 1000) + 'k');
const corr = (x, y) => { const mx = mean(x), my = mean(y); const c = mean(x.map((v, i) => (v - mx) * (y[i] - my))); return c / Math.sqrt(mean(x.map((v) => (v - mx) ** 2)) * mean(y.map((v) => (v - my) ** 2))); };

const PAISES_CLUB = ['España', 'Inglaterra', 'Italia', 'Alemania', 'Francia', 'Portugal', 'Brasil', 'Argentina', 'Países Bajos', 'México'];
const REPS = [30, 40, 50, 60, 70, 78, 85, 92];
const CLUBES_POR_REP = 12;

const todos = [], porRep = {}; let errores = 0;
for (const rep of REPS) {
  porRep[rep] = [];
  for (let k = 0; k < CLUBES_POR_REP; k++) {
    const pais = PAISES_CLUB[(k + rep) % PAISES_CLUB.length];
    const rng = rngBase.fork(`c:${rep}:${k}`);
    const ctx = { rng, fechaPartida, nombresUsados };
    const nombreForm = rng.pick(Object.keys(FORM));
    const club = { pais, reputacion: rep, infraestructuras: { cantera: rng.int(30, 90) } };
    const js = generarPlantillaClub(ctx, { club, posicionesFormacion: FORM[nombreForm] });
    js.forEach((j, i) => { j._id = `${rep}-${k}-${i}`; });
    const { titulares } = ordenarPlantilla(js, FORM[nombreForm]);
    const info = { rep, pais, js, xi: titulares };
    porRep[rep].push(info);
    for (const j of js) {
      todos.push({ ...j, repClub: rep, paisClub: pais });
      const bien = j.valoracion <= j.potencial && j.valoracion >= 1 && j.valoracion <= 99 && !Object.values(j.atributos).some((g) => Object.values(g).some((v) => !(v >= 1 && v <= 99)));
      if (!bien || !Number.isFinite(j.salario) || !Number.isFinite(j.valorMercado)) errores++;
    }
  }
}

console.log(`\n===== BALANCE REPORT (semilla "${seed}") =====`);
console.log(`Jugadores: ${todos.length} | invariantes rotas (ca>pa, NaN, fuera de rango): ${errores}`);

console.log('\n--- 1) Calidad de plantilla por reputación del club (CA) ---');
console.log('rep | XI media | mejor | peor plantilla | edad XI | masa salarial med | valor plantilla med');
for (const rep of REPS) {
  const cs = porRep[rep];
  console.log(`${String(rep).padStart(3)} | ${f1(mean(cs.map((c) => mean(c.xi.map((j) => j.valoracion)))))} | ${f1(mean(cs.map((c) => Math.max(...c.js.map((j) => j.valoracion)))))} | ${f1(mean(cs.map((c) => Math.min(...c.js.map((j) => j.valoracion)))))} | ${f1(mean(cs.map((c) => mean(c.xi.map((j) => j.edad)))))} | ${M(med(cs.map((c) => c.js.reduce((s, j) => s + j.salario, 0))))} | ${M(med(cs.map((c) => c.js.reduce((s, j) => s + j.valorMercado, 0))))}`);
}

console.log('\n--- 2) Margen de crecimiento (potencial - CA) por edad ---');
console.log('edad    | n    | margen medio | p90 | %con margen>=5');
for (const [a, b] of [[16, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 40]]) {
  const g = todos.filter((j) => j.edad >= a && j.edad <= b).map((j) => j.potencial - j.valoracion);
  const s = [...g].sort((x, y) => x - y);
  console.log(`${a}-${b}`.padEnd(7), '|', String(g.length).padEnd(4), '|', f1(mean(g)).padEnd(12), '|', String(s[Math.floor(s.length * 0.9)] ?? '-').padEnd(3), '|', pct(g.filter((x) => x >= 5).length, g.length));
}

console.log('\n--- 3) Edad: distribución global ---');
const hist = {}; todos.forEach((j) => { const b = Math.min(38, Math.max(16, j.edad)); hist[b] = (hist[b] || 0) + 1; });
console.log(Object.keys(hist).map(Number).sort((a, b) => a - b).map((e) => `${e}:${pct(hist[e], todos.length)}`).join('  '));

console.log('\n--- 4) Coherencia física (jugadores de campo) ---');
const campo = todos.filter((j) => j.posicionPrincipal !== 'POR');
const vv = campo.map((j) => j.atributos.fisico.velocidad), aa = campo.map((j) => j.atributos.fisico.aceleracion);
const grandes = campo.filter((j) => Math.abs(j.atributos.fisico.velocidad - j.atributos.fisico.aceleracion) >= 20).length;
const grupos = {}; campo.forEach((j) => { const k = `${j.posicionPrincipal}|${Math.floor(j.valoracion / 8)}|${Math.floor(j.edad / 4)}`; (grupos[k] = grupos[k] || []).push(j); });
const cs = Object.values(grupos).filter((g) => g.length >= 12).map((g) => corr(g.map((j) => j.atributos.fisico.velocidad), g.map((j) => j.atributos.fisico.aceleracion)));
console.log(`Velocidad↔aceleración: corr intra-perfil (misma posición/CA/edad) ${mean(cs).toFixed(2)} | |vel-acel|>=20: ${pct(grandes, campo.length)} | |vel-acel|>=15: ${pct(campo.filter((j) => Math.abs(j.atributos.fisico.velocidad - j.atributos.fisico.aceleracion) >= 15).length, campo.length)}`);
const vet = campo.filter((j) => j.edad >= 33), jov = campo.filter((j) => j.edad <= 21 && j.valoracion >= 55), vetC = campo.filter((j) => j.edad >= 33 && j.valoracion >= 55);
console.log(`Velocidad media: veteranos(33+, CA≥55) ${f1(mean(vetC.map((j) => j.atributos.fisico.velocidad)))} vs jóvenes(≤21, CA≥55) ${f1(mean(jov.map((j) => j.atributos.fisico.velocidad)))} | Visión media: veteranos ${f1(mean(vetC.map((j) => j.atributos.pase.vision)))} vs jóvenes ${f1(mean(jov.map((j) => j.atributos.pase.vision)))}`);
console.log(`Fuerza media: jóvenes ≤20 ${f1(mean(campo.filter((j) => j.edad <= 20).map((j) => j.atributos.fisico.fuerza)))} vs 26-29 ${f1(mean(campo.filter((j) => j.edad >= 26 && j.edad <= 29).map((j) => j.atributos.fisico.fuerza)))}`);
const perfiles = {}; todos.forEach((j) => { perfiles[j.perfil] = (perfiles[j.perfil] || 0) + 1; });
console.log('Perfiles más comunes:', Object.entries(perfiles).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${pct(v, todos.length)}`).join(', '));
console.log(`Zurdos: ${pct(todos.filter((j) => j.piernaBuena === 'izquierda').length, todos.length)} | LI/EI/MI zurdos: ${pct(todos.filter((j) => ['LI', 'EI', 'MI', 'CAI'].includes(j.posicionPrincipal) && j.piernaBuena === 'izquierda').length, todos.filter((j) => ['LI', 'EI', 'MI', 'CAI'].includes(j.posicionPrincipal)).length)} | con posición secundaria: ${pct(todos.filter((j) => j.posicionesSecundarias.length).length, todos.length)}`);

console.log('\n--- 5) Nacionalidad: % extranjeros por reputación (todos los países) ---');
console.log(REPS.map((rep) => { const g = todos.filter((j) => j.repClub === rep); return `rep${rep}: ${pct(g.filter((j) => j.nacionalidad !== j.paisClub).length, g.length)}`; }).join('  '));
for (const pc of ['Brasil', 'Inglaterra', 'España']) {
  const g = todos.filter((j) => j.paisClub === pc && j.repClub >= 78 && j.nacionalidad !== pc);
  const c = {}; g.forEach((j) => { c[j.nacionalidad] = (c[j.nacionalidad] || 0) + 1; });
  console.log(`Origen de extranjeros en ${pc} (rep≥78):`, Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} ${v}`).join(', '));
}
console.log(`Nombres duplicados: ${todos.length - new Set(todos.map((j) => j.nombre)).size}`);

console.log('\n--- 6) Valor de mercado y salario (mediana) por CA ---');
console.log('CA     | valor mediano | salario mediano | n');
for (const [a, b] of [[30, 45], [46, 55], [56, 65], [66, 72], [73, 78], [79, 84], [85, 92]]) {
  const g = todos.filter((j) => j.valoracion >= a && j.valoracion <= b);
  console.log(`${a}-${b}`.padEnd(6), '|', M(med(g.map((j) => j.valorMercado))).padEnd(13), '|', M(med(g.map((j) => j.salario))).padEnd(15), '|', g.length);
}

console.log('\n--- 7) Personalidad ---');
const et = {}; todos.forEach((j) => { et[j.personalidad.etiqueta] = (et[j.personalidad.etiqueta] || 0) + 1; });
console.log(Object.entries(et).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${pct(v, todos.length)}`).join(', '));

console.log('\n--- 8) Staff: calidad y salario por rol según reputación del club ---');
const staff = [];
for (const rep of [35, 60, 85, 94]) for (const tipo of Object.keys(ROLES)) for (let i = 0; i < 25; i++) {
  const rng = rngBase.fork(`s:${rep}:${tipo}:${i}`);
  staff.push({ rep, ...generarEmpleado({ rng, fechaPartida, nombresUsados }, { tipo, club: { pais: PAISES_CLUB[i % PAISES_CLUB.length], reputacion: rep } }) });
}
console.log('rol'.padEnd(20), [35, 60, 85, 94].map((r) => `rep${r} Q/€`.padEnd(15)).join(''), 'edad med');
for (const tipo of Object.keys(ROLES)) {
  const cols = [35, 60, 85, 94].map((r) => { const g = staff.filter((s) => s.tipo === tipo && s.rep === r); return `${Math.round(mean(g.map((s) => s.ficha.calidad)))}/${M(med(g.map((s) => s.salario)))}`.padEnd(15); });
  console.log(tipo.padEnd(20), cols.join(''), f1(mean(staff.filter((s) => s.tipo === tipo).map((s) => s.edad))));
}
const principales = staff.filter((s) => s.tipo === 'entrenadorPrincipal');
console.log(`Dispersión de calidad (sd) entrenador principal a rep60: ${f1(Math.sqrt(mean(principales.filter((s) => s.rep === 60).map((s) => (s.ficha.calidad - mean(principales.filter((x) => x.rep === 60).map((x) => x.ficha.calidad))) ** 2))))}`);
const lic = {}; principales.forEach((s) => { lic[s.licencia] = (lic[s.licencia] || 0) + 1; });
console.log('Licencias entrenadores principales:', JSON.stringify(lic), '| exjugadores:', pct(principales.filter((s) => s.carrera.exJugador).length, principales.length));
const ej = principales.find((s) => s.rep === 85);
console.log('\nEjemplo entrenador principal (rep 85):', JSON.stringify({ nombre: ej.nombre, edad: ej.edad, nac: ej.nacionalidad, licencia: ej.licencia, rep: ej.reputacion, etiqueta: ej.ficha.etiqueta, estilo: ej.ficha.estiloPreferido, formaciones: ej.ficha.formacionesPreferidas, salario: ej.salario, ficha: ej.ficha }, null, 1));

console.log('\n--- 9) Simulación de carreras (progresión anual, entrenamiento normal) ---');
const prospectos = todos.filter((j) => j.edad <= 19 && j.potencial - j.valoracion >= 10 && j.valoracion >= 45).slice(0, 400);
const rngP = rngBase.fork('prog');
const simular = (j0, factorEntrenamiento) => {
  let j = JSON.parse(JSON.stringify({ posicionPrincipal: j0.posicionPrincipal, edad: j0.edad, valoracion: j0.valoracion, potencial: j0.potencial, atributos: j0.atributos, desarrollo: j0.desarrollo, personalidad: j0.personalidad, lesiones: j0.lesiones }));
  const curva = [j.valoracion], edades = [j.edad];
  while (j.edad < 36) { const r = progresarUnAnio(rngP, j, { factorEntrenamiento }); j = { ...j, edad: r.edad, valoracion: r.valoracion, atributos: r.atributos }; curva.push(j.valoracion); edades.push(j.edad); }
  return { curva, edades };
};
for (const fe of [0.7, 1.0, 1.3]) {
  const sims = prospectos.slice(0, 80).map((j0) => ({ j0, ...simular(j0, fe) }));
  const frac = sims.map((e) => Math.max(...e.curva) / e.j0.potencial);
  const ganancia = sims.map((e) => Math.max(...e.curva) - e.curva[0]);
  const pico = sims.map((e) => e.edades[e.curva.indexOf(Math.max(...e.curva))]);
  console.log(`Entrenamiento x${fe}: ${sims.length} prospectos | mejora media +${f1(mean(ganancia))} CA | % del PA en el pico: ${f1(100 * mean(frac))}% (min ${f1(100 * Math.min(...frac))}%) | edad media del pico: ${f1(mean(pico))}`);
}
for (const j0 of prospectos.filter((j) => j.valoracion >= 55).slice(0, 3)) {
  const e = simular(j0, 1);
  console.log(`  ${j0.posicionPrincipal} ${j0.desarrollo.ritmo} CA${j0.valoracion}/PA${j0.potencial} | ` + e.edades.map((a, i) => `${a}:${e.curva[i]}`).filter((_, i) => i % 2 === 0).join(' '));
}
console.log('\nFin del informe.');
