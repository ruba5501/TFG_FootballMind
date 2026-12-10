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
 */
const { clamp, interp } = require('../lib/rngSemillaJugEmp');
const B = require('../config/balance');
const { GRUPOS, CLUSTER, RELEVANCIA, AFINIDADES, ATRIBUTOS, calcularOverall, calibrar } = require('../config/posiciones');
const { ARQUETIPOS, ALTURA_BASE } = require('../config/arquetipos');
const { EDAD_PICO_BASE, RITMOS, HEADROOM_MEDIO, desplazamientoEdad } = require('../config/curvas');
const { PAISES } = require('../config/paises');
const { generarPersona, etiquetaPersonalidad } = require('./persona');
const eco = require('./economia');

const POS_AGRESIVIDAD = { DFC: 8, MCD: 10, LD: 2, LI: 2, MC: 2, POR: -10, MCO: -8, MD: -4, MI: -4, ED: -6, EI: -6, SD: -2 };
const POS_LIDERAZGO = { DFC: 4, POR: 4, MC: 3, MCD: 3 };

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
  return v; // sin redondear/clampear aún (se aplican los mods del arquetipo después)
}

function generarAtributos(rng, { pos, T, edad, arquetipo, altura, mental, esFilial = false }) {
  const rel = RELEVANCIA[pos], esPor = pos === 'POR';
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

  for (const { g, n, i, key } of ATRIBUTOS) {
    const r = rel[g][i];
    const mod = (arquetipo && arquetipo.mods && arquetipo.mods[key]) || 0;
    if (g === 'mental') { attrs.mental[n] = mental[n] + mod; continue; }
    if (g === 'portero' && !esPor) { attrs.portero[n] = rng.int(4, 16); continue; }

    let base = T * (1.04 - (g === 'fisico' ? 0.62 : 0.78) * Math.pow(1 - r, 1.15));
    if (esPor && g !== 'portero' && g !== 'fisico' && r < 0.2) base *= 0.6;

    const ruido = g === 'fisico'
      ? B.CUERPO.SD_FISICO * zFis[n]
      : B.CUERPO.SD_TECNICO * (0.6 * zc[CLUSTER[key]] + 0.8 * z());

    // Chispa física temprana en jóvenes/filial: se intuye el rasgo físico sin disparar stats adultos de golpe
    let chispa = 0;
    if (g === 'fisico' && (esFilial || edad <= 18) && chispaFisica.has(n) && (mod > 0 || rng.chance(0.22))) {
      chispa = rng.range(2.5, 5.5);
    }

    attrs[g][n] = base + ruido + desplazamientoEdad(key, edad, esPor) + mod + chispa;
  }

  for (const k of Object.keys(attrs.mental)) {
    attrs.mental[k] = clamp(attrs.mental[k], 8, B.LIMITES.MENTAL_MAX);
  }

  calibrar(pos, attrs, T, { maxAttr: B.LIMITES.ATTR_MAX });

  for (const { g, n, key } of ATRIBUTOS) {
    if (g === 'mental') continue;
    let val = attrs[g][n];
    const mod = (arquetipo && arquetipo.mods && arquetipo.mods[key]) || 0;

    if (g === 'fisico') {
      // Picos físicos altos: más probables si el arquetipo potencia el atributo; raros si no hay apoyo
      if (val >= 94 && mod <= 0 && !rng.chance(0.15)) {
        val = rng.range(87, 93.5);
      }
    } else if (val >= 96) {
      // Atributos no físicos de 96+: casi reservados a superestrellas
      const esSuperestrella = T >= 90 && rng.chance(0.2);
      if (!esSuperestrella) val = rng.range(91, 95.4);
    }

    attrs[g][n] = Math.round(clamp(val, 1, B.LIMITES.ATTR_MAX));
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

function generarSecundarias(rng, pos, attrs, ca, p) {
  const familiaridad = { [pos]: 20 };
  const sec = [];
  if (pos !== 'POR') {
    for (const c of rng.shuffle(AFINIDADES[pos])) {
      if (sec.length >= 3) break;
      const perdida = ca - calcularOverall(c, attrs);            // lo que pierde jugando ahí
      if (perdida > 7) continue;                                  // sus atributos no encajan: no es una posición real para él
      if (!rng.chance(clamp(0.62 - 0.05 * perdida, 0.1, 0.8))) continue;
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
  const persona = generarPersona(ctx, { tipo: 'jugador', paisClub: club.pais, federacion: club.federacion, reputacion: repClub, calidad: ca, edad, esFilial });
  const cuerpo = generarCuerpo(rng, pos, arquetipo, persona.nacionalidad);
  const mental = generarMental(rng, { pos, T: ca, edad, p: persona.personalidad });
  const atributos = generarAtributos(rng, { pos, T: ca, edad, arquetipo, altura: cuerpo.altura, mental });
  const valoracion = Math.round(calcularOverall(pos, atributos));
  const { potencial, desarrollo } = generarDesarrollo(rng, { pos, edad, ca: valoracion, repClub, esFilial, normCantera, potencialMult });
  const piernas = generarPiernas(rng, pos, valoracion);
  const sec = generarSecundarias(rng, pos, atributos, valoracion, persona.personalidad);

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
    esFilial: false,
    normCantera: 0
  });

  return {
    ...jugador,
    dorsal: null,
    salario: 0,
    finContrato: null,
    mercado: { transferible: true, cedible: false, clausulaRescision: 0 }
  };
}

module.exports = { generarJugador, generarJugadorAgenteLibre, generarAtributos, generarMental, generarCuerpo };
