'use strict';
/**
 * NÚCLEO COMÚN DE IDENTIDAD. Un jugador y un empleado nacen de aquí: nombre, nacionalidad, edad/fecha de nacimiento,
 * idiomas y personalidad. NO genera contratos ni economía (eso vive en economia.js).
 *
 * ctx = { rng, fechaPartida: Date, nombresUsados: Set<string> }
 */
const { clamp, interp } = require('../lib/rngSemillaJugEmp');
const B = require('../config/balance').NACIONALIDAD;
const { PAISES, AFINIDAD, normalizarPais, archivoBandera, infoPais } = require('../config/paises');
const { IDENTIDADES, IDENTIDADES_EXOTICAS, IDENTIDAD_GLOBAL } = require('../data/nombres');

// ---------- Pools de nombres (filtrados y cacheados) ----------
const _cache = {};
function poolNombres(clave) {
  if (_cache[clave]) return _cache[clave];
  const src = IDENTIDADES[clave] || IDENTIDADES_EXOTICAS[clave] || IDENTIDAD_GLOBAL;
  const nombres = [...new Set(src.nombres)];
  const apellidos = [...new Set(src.apellidos)];
  // Pesos tipo Zipf suave: los apellidos al principio de la lista son más frecuentes.
  const pesosApellido = apellidos.map((_, i) => 1 / Math.pow(i + 4, 0.7));
  return (_cache[clave] = { nombres, apellidos, pesosApellido });
}
const esCompuesto = (n) => /[\s-]/.test(n);

function elegirNombre(ctx, nacionalidad, edad, federacion) {
  const { rng, nombresUsados } = ctx;
  const pool = poolNombres(infoPais(nacionalidad, federacion).pool);
  // Los nombres compuestos ("Juan Carlos") son de generaciones mayores.
  const pesoNombre = (n) => {
    let w = 1;
    if (esCompuesto(n)) w *= edad >= 42 ? 2.5 : edad >= 33 ? 0.8 : 0.15;
    return w;
  };
  let candidato = null;
  for (let intento = 0; intento < 12; intento++) {
    const nombre = rng.weighted(pool.nombres, pesoNombre);
    const idx = rng.weighted(pool.apellidos.map((_, i) => i), (i) => pool.pesosApellido[i]);
    candidato = `${nombre} ${pool.apellidos[idx]}`;
    if (!nombresUsados.has(candidato)) break;
  }
  nombresUsados.add(candidato);
  return candidato;
}

// ---------- Nacionalidad ----------
function pesoOrigenJugador(origen, afin, calidad) {
  const c = PAISES[origen];
  return c.talento * interp(calidad, B.TILT_JUGADOR[c.tier]) * (afin[origen] || 1);
}
function pesoOrigenStaff(origen, afin) {
  const c = PAISES[origen];
  return Math.pow(c.talento, 0.6) * B.TILT_STAFF[c.tier] * c.escuela * (afin[origen] || 1);
}
function elegirNacionalidad(ctx, { paisClub, federacion, reputacion, calidad, tipo, esFilial }) {
  const { rng } = ctx;
  const pc = normalizarPais(paisClub);
  const cfg = infoPais(pc, federacion);
  const afin = AFINIDAD[pc] || AFINIDAD[normalizarPais(federacion || '')] || {};
  const tabla = tipo === 'jugador' ? B.PROB_EXTRANJERO_JUGADOR : B.PROB_EXTRANJERO_STAFF;
  let p = interp(reputacion, tabla) * (cfg ? cfg.cuotaExtranjeros : 1);
  if (esFilial) p *= B.FILIAL_FACTOR_EXTRANJERO;
  if (!rng.chance(clamp(p, 0, B.MAX_PROB))) return pc;
  const candidatos = Object.keys(PAISES).filter((x) => x !== pc);
  return tipo === 'jugador'
    ? rng.weighted(candidatos, (o) => pesoOrigenJugador(o, afin, calidad))
    : rng.weighted(candidatos, (o) => pesoOrigenStaff(o, afin));
}

// ---------- Personalidad (0-100, ocultable en el juego hasta que el scouting/convivencia la revele) ----------
function generarPersonalidad(rng, edad, tipo) {
  const g = (m, sd) => rng.gauss(m, sd);
  let prof = g(tipo === 'jugador' ? 58 : 66, 16) + clamp((edad - 24) * 0.8, -4, 8);
  const amb = g(58, 17) + 0.25 * (prof - 58);
  const leal = g(52, 20);
  const temp = g(48, 19) - 0.2 * (prof - 58);
  const pres = g(52, 18) + 0.15 * (prof - 58);
  const adap = g(52, 18);
  const c = (x) => Math.round(clamp(x, 5, 97));
  const p = { profesionalidad: c(prof), ambicion: c(amb), lealtad: c(leal), temperamento: c(temp), presion: c(pres), adaptabilidad: c(adap) };
  return p;
}
function etiquetaPersonalidad(p, liderazgo = 0) {
  if (liderazgo >= 80 && p.profesionalidad >= 55) return 'Líder nato';
  if (p.profesionalidad >= 78 && p.ambicion >= 60) return 'Modélico';
  if (p.profesionalidad <= 35 && p.temperamento >= 60) return 'Rebelde';
  if (p.ambicion >= 75 && p.lealtad <= 40) return 'Mercenario';
  if (p.lealtad >= 78) return 'Fiel';
  if (p.presion >= 78) return 'Jugador de grandes citas';
  if (p.presion <= 28) return 'Se encoge en las grandes citas';
  if (p.temperamento >= 78) return 'Volcánico';
  if (p.profesionalidad <= 38) return 'Irregular';
  return 'Equilibrado';
}

// ---------- Idiomas ----------
function generarIdiomas(ctx, nacionalidad, paisClub, federacion, reputacion, personalidad) {
  const { rng } = ctx;
  const nativos = [...infoPais(nacionalidad, federacion).idiomas];
  const idiomas = [...nativos];
  const add = (i) => { if (!idiomas.includes(i)) idiomas.push(i); };
  if (rng.chance(interp(reputacion, B.PROB_INGLES))) add('Inglés');
  if (nacionalidad !== paisClub && rng.chance(B.PROB_IDIOMA_CLUB_EXTRANJERO + personalidad.adaptabilidad / 250)) {
    add(infoPais(paisClub, federacion).idiomas[0]);
  }
  return idiomas;
}

// ---------- API ----------
function fechaNacimientoDesdeEdad(ctx, edad) {
  const f = new Date(ctx.fechaPartida);
  f.setFullYear(f.getFullYear() - edad);
  f.setDate(f.getDate() - ctx.rng.int(0, 364)); // cumple años dentro del último año => su edad en la fecha de partida es `edad`
  return f;
}

function generarPersona(ctx, { tipo, paisClub, federacion = null, reputacion, calidad, edad, esFilial = false, nacionalidadForzada = null }) {
  const pc = normalizarPais(paisClub);
  const nacionalidad = nacionalidadForzada ? normalizarPais(nacionalidadForzada) : elegirNacionalidad(ctx, { paisClub: pc, federacion, reputacion, calidad, tipo, esFilial });
  const personalidad = generarPersonalidad(ctx.rng, edad, tipo);
  return {
    nombre: elegirNombre(ctx, nacionalidad, edad, federacion),
    nacionalidad,
    bandera: archivoBandera(nacionalidad),
    edad,
    fechaNacimiento: fechaNacimientoDesdeEdad(ctx, edad),
    idiomas: generarIdiomas(ctx, nacionalidad, pc, federacion, reputacion, personalidad),
    personalidad
  };
}

module.exports = { generarPersona, etiquetaPersonalidad, elegirNacionalidad, fechaNacimientoDesdeEdad };
