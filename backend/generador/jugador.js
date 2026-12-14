'use strict';
/**
 * Generador de UN jugador a partir de una calidad objetivo (ca), posición y edad ya decididas por quien planifica la plantilla.
 *
 * Principios de realismo:
 *  1. Los atributos físicos salen de FACTORES LATENTES correlacionados (velocidad↔aceleración ≈0.73; altura→fuerza/agilidad).
 *     Una velocidad alta con aceleración muy baja es posible pero rara (~1-2%).
 *  2. Atributos técnicos comparten factor de "clúster" (regate↔control, definición↔potencia...).
 *  3. La edad cambia la COMPOSICIÓN del jugador (veterano: menos velocidad, más lectura de juego), no su CA.
 *  4. Los atributos mentales salen de la PERSONALIDAD, no del CA.
 *  5. `valoracion` = calcularOverall(atributos): una sola fuente de verdad. El CA objetivo se alcanza calibrando.
 *  6. `potencial` = CA + margen según edad (curva HEADROOM_MEDIO) con dispersión log-normal, jóvenes prometedores,
 *     casos estancados y "wonderkids". Todo jugador joven tiene margen de mejora.
 *  7. IDENTIDAD POR JERARQUÍA: cada atributo es FIRMA (T+2..T+6), REFUERZO/NÚCLEO (T−10..T+1), FUNCIONAL (T−22..T−8) o
 *     DEBILIDAD (0.30T..0.62T, con cola hasta 0.24T) según RELEVANCIA[posición] + perfil. El calibrado al CA no saca a
 *     ningún atributo de su zona. Un pequeño % de jugadores son "completos" (debilidades suaves).
 *  8. TODOS los atributos se guardan como enteros.
 */
const { clamp, interp } = require('../lib/rngSemillaJugEmp');
const B = require('../config/balance');
const { GRUPOS, CLUSTER, RELEVANCIA, AFINIDADES, ATRIBUTOS, TOPES, calcularOverall, comprimirTecnico,
  topeTecnico, techoAbsoluto, clasificarAfinidad, rangosAfinidad, valorAfinidad, calibrarAfinidad } = require('../config/posiciones');
const { ARQUETIPOS, ALTURA_BASE } = require('../config/arquetipos');
const { EDAD_PICO_BASE, RITMOS, HEADROOM_MEDIO, desplazamientoEdad } = require('../config/curvas');
const { PAISES } = require('../config/paises');
const { generarPersona, etiquetaPersonalidad } = require('./persona');
const eco = require('./economia');

const POS_AGRESIVIDAD = { DFC: 8, MCD: 10, LD: 2, LI: 2, MC: 2, POR: -10, MCO: -8, MD: -4, MI: -4, ED: -6, EI: -6, SD: -2 };
const POS_LIDERAZGO = { DFC: 4, POR: 4, MC: 3, MCD: 3 };

const AF = B.AFINIDAD;
const MENTAL_MAX = Math.min(TOPES.tecnico, (B.LIMITES && B.LIMITES.MENTAL_MAX) || TOPES.tecnico);

function generarCuerpo(rng, pos, arquetipo, nacionalidad) {
  const [mu, sd] = ALTURA_BASE[pos];
  const [media, desv] = arquetipo.altura ? [(arquetipo.altura[0] + arquetipo.altura[1]) / 2, (arquetipo.altura[1] - arquetipo.altura[0]) / 4] : [mu, sd];
  const off = (PAISES[nacionalidad] && PAISES[nacionalidad].alturaOffset) || 0;
  const altura = Math.round(clamp(rng.gauss(media + off, desv), 160, 205));
  const bmi = clamp(rng.gauss(B.CUERPO.BMI_MEDIA, B.CUERPO.BMI_SD), 20, 25.5);
  return { altura, peso: Math.round(bmi * Math.pow(altura / 100, 2)) };
}

function generarMental(rng, { pos, T, edad, p }) {
  const n = (sd) => rng.gauss(0, sd);
  const v = {
    concentracion: 12 + 0.5 * p.profesionalidad + 0.35 * T + n(6) + clamp((edad - 22) * 0.5, -2, 4),
    liderazgo: 8 + 0.32 * T + 0.2 * p.profesionalidad + 1.2 * clamp(edad - 22, -3, 12) + (POS_LIDERAZGO[pos] || 0) + n(12),
    agresividad: 10 + 0.55 * p.temperamento + 0.1 * T + (POS_AGRESIVIDAD[pos] || 0) + n(8),
    motivacion: 10 + 0.35 * p.ambicion + 0.3 * p.profesionalidad + 0.2 * T + n(7),
    composturaBajoPresion: 10 + 0.45 * p.presion + 0.3 * T + 0.5 * clamp(edad - 22, 0, 8) + n(7)
  };
  return v; // sin redondear/clampear aún (se aplican los mods del arquetipo y los topes en generarAtributos)
}

/**
 * ¿Es un jugador "completo" (Valverde / Bellingham / Alaba)? Excepción valiosa:
 *  - perfiles *_COMPLETO: con probabilidad PERFIL_PROB a partir de PERFIL_MIN_CA;
 *  - el resto, con una probabilidad pequeña que crece con el CA (0 en media baja).
 * Los porteros no aplican (su identidad ya es "portero").
 */
function decidirCompleto(rng, { pos, ca, arquetipo }) {
  if (pos === 'POR') return false;
  const C = AF.COMPLETO;
  if (/_COMPLETO$/.test(arquetipo.id)) return ca >= C.PERFIL_MIN_CA && rng.chance(C.PERFIL_PROB);
  return rng.chance(interp(ca, C.PROB_ALEATORIA));
}

/** Devuelve a [min,max] un valor que se sale, rebotando: evita que el ruido amontone valores en los bordes de la zona. */
function reflejar(v, min, max) {
  if (v > max) v = 2 * max - v;
  else if (v < min) v = 2 * min - v;
  return clamp(v, min, max);
}

function generarAtributos(rng, { pos, T, edad, arquetipo, altura, mental, esFilial = false, completo = false }) {
  const esPor = pos === 'POR';
  const z = () => rng.gauss(0, 1);
  const hz = (altura - 181) / 6.5;

  // Factores latentes físicos (varianza ≈ 1 cada uno). Velocidad y aceleración comparten zV.
  const zAtl = z(), zV = z(), zS = z(), zA = z(), zStr = z(), zSta = z(), zAg = z(), zJ = z(), zE = z();
  const zFis = {
    velocidad: 0.45 * zAtl + 0.78 * zV + 0.43 * zS + 0.05 * hz,
    aceleracion: 0.45 * zAtl + 0.78 * zV + 0.43 * zA - 0.30 * hz,
    agilidad: 0.40 * zAtl + 0.35 * zV + 0.84 * zAg - 0.35 * hz,
    fuerza: 0.30 * zAtl + 0.90 * zStr + 0.45 * hz,
    resistencia: 0.40 * zAtl + 0.90 * zSta,
    equilibrio: 0.30 * zAtl + 0.35 * zStr + 0.35 * zAg + 0.70 * zE - 0.15 * hz,
    salto: 0.35 * zAtl + 0.35 * zStr + 0.80 * zJ + 0.10 * hz
  };
  const zc = { toque: z(), creacion: z(), remate: z(), defensivo: z(), aereo: z(), portero: z() };

  const attrs = {};
  for (const g of Object.keys(GRUPOS)) attrs[g] = {};

  const chispaFisica = new Set(['velocidad', 'aceleracion', 'agilidad', 'salto']);
  const niveles = (arquetipo && arquetipo.niveles) || {};
  const ajustes = (arquetipo && arquetipo.ajustes) || {};
  const rangos = {};                       // rangos por grupo (solo dependen de pos, grupo y T)
  const items = [];                        // atributos no mentales que entran en el calibrado al CA

  for (const { g, n, i, key } of ATRIBUTOS) {
    const mod = ajustes[key] || 0;
    const nivel = niveles[key] || null;

    // Mentales: salen de la personalidad (+ mod del arquetipo). Siempre enteros.
    if (g === 'mental') {
      let v = mental[n] + mod;
      if (nivel === 'firma') v = Math.max(v, T + AF.MENTAL_FIRMA_MIN + Math.abs(rng.gauss(0, AF.MENTAL_FIRMA_SD)));
      attrs.mental[n] = Math.round(clamp(comprimirTecnico(v, T), 8, MENTAL_MAX));
      continue;
    }
    if (g === 'portero' && !esPor) { attrs.portero[n] = rng.int(4, 16); continue; }

    // 1) ¿Qué es este atributo para ESTE jugador? (posición + perfil → nivel)
    const clase = clasificarAfinidad(pos, g, i, mod, completo, nivel);
    const rg = rangos[g] || (rangos[g] = rangosAfinidad(pos, g, T));
    const info = valorAfinidad(clase, rg);
    const fis = g === 'fisico';

    // Cola de debilidades extremas (p. ej. un central negado para el tiro)
    if (!fis && info.tier === 'debil' && pos !== 'POR' && rng.chance(AF.COLA.PROB)) {
      info.centro = T * rng.range(...AF.COLA.F);
      info.min = Math.max(AF.SUELO, T * AF.COLA.F[0]);
    }

    // 2) Ruido: técnicos con factor de clúster + individual (sd según nivel); físicos con factores latentes correlacionados.
    const ruido = fis ? AF.RUIDO.FISICO * zFis[n] : AF.RUIDO[info.tier] * (0.6 * zc[CLUSTER[key]] + 0.8 * z());
    const holgura = fis ? AF.HOLGURA_FISICO : 0;
    const min = info.min - holgura, max = info.max + holgura;
    const base = fis ? clamp(info.centro + ruido, min, max) : reflejar(info.centro + ruido, min, max);

    // Chispa física temprana en jóvenes/filial: se intuye el rasgo físico sin disparar stats adultos de golpe
    let chispa = 0;
    if (fis && (esFilial || edad <= 18) && chispaFisica.has(n) && (nivel === 'firma' || nivel === 'refuerzo' || rng.chance(0.22))) {
      chispa = rng.range(2.5, 5.5);
    }

    // 3) La edad cambia la COMPOSICIÓN: desplaza el valor y los DOS límites de su zona.
    const dEdad = desplazamientoEdad(key, edad, esPor);
    items.push({ g, n, i, raw: base + dEdad + chispa, min: min + dEdad, max: max + dEdad + chispa, sens: AF.SENS[info.tier],
      rescatable: info.tier === 'nucleo' || info.tier === 'refuerzo' || info.tier === 'funcional',
      techo: Math.min(techoAbsoluto(T), topeTecnico(T) + Math.max(0, dEdad)) });
  }

  // Calibrado al CA dentro de las zonas.
  calibrarAfinidad(pos, attrs, items, T, T, arquetipo);

  // Cierre: todo entero y dentro de topes duros.
  for (const { g, n } of ATRIBUTOS) {
    const tope = g === 'fisico' ? TOPES.fisico : TOPES.tecnico;
    attrs[g][n] = Math.round(clamp(attrs[g][n], g === 'mental' ? 8 : 1, tope));
  }

  return attrs;
}

function generarDesarrollo(rng, { pos, edad, ca, repClub, esFilial, normCantera, potencialMult = 1 }) {
  const P = B.POTENCIAL;
  const ritmo = rng.weighted(Object.fromEntries(Object.entries(RITMOS).map(([k, v]) => [k, v.peso])));
  const edadPico = +(EDAD_PICO_BASE[pos] + RITMOS[ritmo].picoShift + rng.gauss(0, 0.6)).toFixed(1);
  const edadDeclive = +(edadPico + (pos === 'POR' ? 5 : 3.5) + rng.gauss(0, 0.8)).toFixed(1);
  const volatilidad = +clamp(rng.gauss(1, 0.25), 0.5, 1.6).toFixed(2);

  let margen = interp(edad, HEADROOM_MEDIO) * RITMOS[ritmo].headroom * rng.lognormal(P.SIGMA_LOGNORMAL);
  if (edad <= P.WONDERKID_EDAD_MAX && rng.chance(P.PROB_WONDERKID)) margen *= rng.range(...P.WONDERKID_MULT);
  else if (edad <= 26 && rng.chance(P.PROB_ESTANCADO)) margen *= P.ESTANCADO_MULT;
  margen *= Math.max(0.7, 1 + P.BONUS_REP_CLUB * (repClub - 50));
  if (esFilial) margen *= P.CANTERA_MULT[0] + P.CANTERA_MULT[1] * normCantera;
  margen *= potencialMult;
  if (edad >= 31) margen = 0;
  const potencial = Math.min(B.LIMITES.PA_MAX, Math.round(ca + margen));
  return { potencial, desarrollo: { ritmo, edadPico, edadDeclive, volatilidad } };
}

function generarPiernas(rng, pos, ca) {
  const zurdo = rng.chance(B.PIERNA.ZURDO_POR_POSICION[pos] ?? B.PIERNA.ZURDO_BASE);
  let mala = Number(rng.weighted(B.PIERNA.PIERNA_MALA_PESOS));
  if (ca >= 82 && rng.chance(0.35)) mala = Math.min(5, mala + 1);
  if ((pos === 'DFC' || pos === 'POR') && rng.chance(0.4)) mala = Math.max(1, mala - 1);
  return { piernaBuena: zurdo ? 'izquierda' : 'derecha', piernaMala: mala };
}

function generarSecundarias(rng, pos, attrs, p) {
  const S = B.SECUNDARIAS;
  const referencia = calcularOverall(pos, attrs);                // sin perfil: se compara posición contra posición
  const familiaridad = { [pos]: 20 };
  const sec = [];
  if (pos !== 'POR') {
    for (const c of rng.shuffle(AFINIDADES[pos])) {
      if (sec.length >= S.MAX) break;
      const perdida = referencia - calcularOverall(c, attrs);    // lo que pierde jugando ahí
      if (perdida > S.PERDIDA_MAX) continue;                                  // sus atributos no encajan: no es una posición real para él
      if (!rng.chance(clamp(S.PROB_BASE - S.PROB_PEND * perdida, S.PROB_MIN, S.PROB_MAX))) continue;
      sec.push(c);
      familiaridad[c] = Math.round(clamp(20 - perdida * 1.8 - rng.range(0, 4), 8, 18));
    }
  }
  const versatilidad = Math.round(clamp(sec.length * 1.2 + (p.adaptabilidad - 50) / 40 + rng.gauss(0, 0.5), 0, 5));
  return { posicionesSecundarias: sec, familiaridadPosiciones: familiaridad, versatilidad };
}

function generarEstadoInicial(rng, { rolEquipo, personalidad: p, consistencia, esFilial }) {
  const deltaRol = { clave: 6, importante: 3, suplente: -2, reserva: esFilial ? -2 : -7, promesa: -1 }[rolEquipo] || 0;
  const satisfaccion = clamp(rng.gauss(76, 9) + deltaRol - (p.ambicion - 50) * 0.15, 25, 100);
  const moral = clamp(rng.gauss(78, 8) + (p.profesionalidad - 50) * 0.1 + deltaRol * 0.6, 30, 100);
  return {
    forma: 100,
    moral: Math.round(moral),
    satisfaccion: Math.round(satisfaccion),
    lesion: null,
    sanciones: [],
    rendimiento: Math.round(clamp(rng.gauss(80, 6) + (consistencia - 50) * 0.05, 45, 100))
  };
}

/**
 * @param ctx {rng, fechaPartida, nombresUsados}
 * @param p {pos, ca, edad, rolEquipo, club:{pais,reputacion}, esFilial, normCantera}
 */
function generarJugador(ctx, p) {
  const { rng } = ctx;
  const { pos, edad, esFilial = false, normCantera = 0, club, potencialMult = 1 } = p;
  const ca = clamp(p.ca, B.LIMITES.CA_MIN, B.LIMITES.CA_MAX);
  const repClub = club.reputacion;

  const arquetipo = rng.weighted(ARQUETIPOS[pos], (a) => a.peso);
  const persona = generarPersona(ctx, { tipo: 'jugador', paisClub: club.pais, federacion: club.federacion, reputacion: repClub, calidad: ca, edad, esFilial, nacionalidadForzada: p.nacionalidad || null });
  const cuerpo = generarCuerpo(rng, pos, arquetipo, persona.nacionalidad);
  const mental = generarMental(rng, { pos, T: ca, edad, p: persona.personalidad });
  const completo = decidirCompleto(rng, { pos, ca, arquetipo });
  const atributos = generarAtributos(rng, { pos, T: ca, edad, arquetipo, altura: cuerpo.altura, mental, esFilial, completo });
  const valoracion = Math.round(calcularOverall(pos, atributos, arquetipo.id));
  const { potencial, desarrollo } = generarDesarrollo(rng, { pos, edad, ca: valoracion, repClub, esFilial, normCantera, potencialMult });
  const piernas = generarPiernas(rng, pos, valoracion);
  const sec = generarSecundarias(rng, pos, atributos, persona.personalidad);

  const consistencia = Math.round(clamp(rng.gauss(55, 14) + 0.35 * (persona.personalidad.profesionalidad - 55) + 0.2 * (atributos.mental.concentracion - 55), 10, 95));
  const lesiones = {
    propension: Math.round(clamp(rng.gauss(45, 17) + (edad > 30 ? (edad - 30) * 2.5 : 0) - 0.15 * (atributos.fisico.resistencia - 60), 1, 99)),
    recuperacion: Math.round(clamp(rng.gauss(55, 15) - (edad > 28 ? (edad - 28) * 1.2 : 0), 5, 99)),
    historial: []
  };

  let rolEquipo = p.rolEquipo;
  if (!esFilial && (rolEquipo === 'reserva' || rolEquipo === 'suplente') && edad <= 21 && potencial - valoracion >= 12) rolEquipo = 'promesa';

  // Contrato y economía (valor y salario salen de la misma calidad/edad/club)
  const anios = eco.aniosContratoJugador(rng, { edad, esFilial, ca: valoracion, repClub });
  const valorMercado = eco.valorMercado({ ca: valoracion, pa: potencial, edad, pos, anosContrato: anios, pais: club.pais });
  const salario = eco.salarioJugador({ ca: valoracion, pa: potencial, edad, repClub, ambicion: persona.personalidad.ambicion, esFilial, pais: club.pais });
  const clausula = esFilial ? 0 : eco.clausulaRescision(rng, valorMercado, rolEquipo === 'clave');

  const etiqueta = etiquetaPersonalidad(persona.personalidad, atributos.mental.liderazgo);
  return {
    nombre: persona.nombre,
    edad,
    fechaNacimiento: persona.fechaNacimiento,
    nacionalidad: persona.nacionalidad,
    bandera: persona.bandera,
    idiomas: persona.idiomas,
    altura: cuerpo.altura,
    peso: cuerpo.peso,
    posicionPrincipal: pos,
    posicionesSecundarias: sec.posicionesSecundarias,
    familiaridadPosiciones: sec.familiaridadPosiciones,
    perfil: arquetipo.id,
    modeloAtributos: 2,             // la valoracion pondera por perfil (ver overallDeJugador)
    completo,                       // true = talento "completo" (debilidades suaves); excepción rara y valiosa
    rolEquipo,
    piernaBuena: piernas.piernaBuena,
    piernaMala: piernas.piernaMala,
    versatilidad: sec.versatilidad,
    valoracion,
    potencial,
    desarrollo,
    personalidad: { ...persona.personalidad, etiqueta },
    consistencia,
    lesiones,
    valorMercado,
    salario,
    finContrato: eco.finContrato(ctx.fechaPartida, anios),
    fechaFinContratoOriginal: null,
    atributos,
    estado: generarEstadoInicial(rng, { rolEquipo, personalidad: persona.personalidad, consistencia, esFilial }),
    mercado: { transferible: false, cedible: false, clausulaRescision: clausula }
  };
}

const POSICIONES_LIBRES = Object.keys(RELEVANCIA);
const PESOS_POS_LIBRES = {
  POR: 0.45,
  DFC: 1.2, LD: 0.9, LI: 0.9, CAD: 0.5, CAI: 0.5,
  MCD: 0.9, MC: 1.2, MCO: 0.8, MD: 0.8, MI: 0.8,
  ED: 0.8, EI: 0.8, SD: 0.6, DC: 1.1
};

function generarJugadorAgenteLibre(ctx, opciones = {}) {
  const { rng } = ctx;
  const paises = Object.keys(PAISES);
  const pesosPais = {};
  for (const p of paises) pesosPais[p] = Math.max(0.1, (PAISES[p] && PAISES[p].talento) || 50);

  const pais = opciones.pais || rng.weighted(paises, (p) => pesosPais[p]);
  const pos = opciones.pos || rng.weighted(POSICIONES_LIBRES, (k) => PESOS_POS_LIBRES[k] ?? 1);

  let edad = opciones.edad;
  if (!Number.isFinite(edad)) {
    const tramo = rng.weighted({ joven: 0.3, medio: 0.5, veterano: 0.2 });
    if (tramo === 'joven') edad = rng.int(18, 22);
    else if (tramo === 'medio') edad = rng.int(23, 29);
    else edad = rng.int(30, 35);
  }

  const repClub = Number.isFinite(opciones.reputacion) ? opciones.reputacion : rng.int(35, 58);
  const baseCa = repClub + rng.gauss(-4, 6) - (edad >= 32 ? (edad - 31) * 1.8 : 0);
  const ca = Number.isFinite(opciones.ca) ? opciones.ca : Math.round(clamp(baseCa, 35, 70));

  const jugador = generarJugador(ctx, {
    pos,
    ca,
    edad,
    rolEquipo: edad <= 21 ? 'promesa' : 'suplente',
    club: { pais, reputacion: repClub },
    esFilial: !!opciones.esFilial,
    normCantera: opciones.normCantera ?? 0,
    potencialMult: opciones.potencialMult ?? 1,
    nacionalidad: opciones.nacionalidad || null     // si viene, la persona nace con esa nacionalidad (misiones de ojeo)
  });

  return {
    ...jugador,
    dorsal: null,
    salario: 0,
    finContrato: null,
    mercado: { transferible: true, cedible: false, clausulaRescision: 0 }
  };
}

module.exports = { generarJugador, generarJugadorAgenteLibre, generarAtributos, generarMental, generarCuerpo, decidirCompleto };
