'use strict';
/**
 * Arquetipos (perfiles de juego) por posición. Se PERSISTEN en jugador.perfil para que el juego/ojeadores los muestren.
 * mods: ajustes en puntos sobre atributos 'grupo.atributo' (antes de calibrar al CA).
 * altura: [min, max] opcional; si no hay, se usa ALTURA_BASE[pos].
 */
const ALTURA_BASE = { POR: [188, 4.5], DFC: [185, 4.5], LD: [176, 4.5], LI: [176, 4.5], CAD: [177, 4.5], CAI: [177, 4.5], MCD: [181, 4.5],
  MC: [178, 5], MCO: [176, 5], MD: [175, 5], MI: [175, 5], ED: [175, 5], EI: [175, 5], SD: [178, 5], DC: [183, 5.5] };

const A = (id, peso, mods = {}, altura = null) => ({ id, peso, mods, altura });
const ARQUETIPOS = {
  POR: [
    A('PORTERO_ESTANDAR', 4),
    A('PORTERO_REFLEJOS', 2, { 'portero.reflejos': 14, 'portero.estirada': 10, 'portero.unoContraUno': 8, 'portero.juegoAereo': -8, 'portero.blocaje': -4 }, [181, 190]),
    A('PORTERO_JUEGO_AEREO', 1.5, { 'portero.juegoAereo': 16, 'portero.blocaje': 10, 'portero.comunicacion': 8, 'portero.reflejos': -5, 'portero.estirada': -6, 'fisico.salto': 6 }, [192, 202]),
    A('PORTERO_LIBERO', 1.5, { 'portero.saque': 16, 'pase.paseCorto': 14, 'pase.paseLargo': 12, 'habilidad.controlBalon': 10, 'portero.comunicacion': 8, 'portero.paradas': -3 }, [185, 195]),
    A('PORTERO_SEGURO', 2, { 'portero.paradas': 10, 'portero.blocaje': 10, 'defensa.colocacion': 10, 'portero.comunicacion': 10, 'portero.penales': 6 })
  ],
  DFC: [
    A('CENTRAL_ESTANDAR', 4),
    A('CENTRAL_SALIDA_BALON', 2, { 'pase.paseCorto': 14, 'pase.paseLargo': 12, 'habilidad.controlBalon': 12, 'pase.vision': 8, 'fisico.velocidad': -8, 'fisico.aceleracion': -8 }),
    A('CENTRAL_DOMINANTE', 2, { 'defensa.duelosAereos': 10, 'tiro.remateCabeza': 14, 'fisico.fuerza': 10, 'fisico.salto': 8, 'fisico.velocidad': -10, 'fisico.aceleracion': -10, 'pase.paseCorto': -8 }, [188, 198]),
    A('CENTRAL_RAPIDO', 1.5, { 'fisico.velocidad': 14, 'fisico.aceleracion': 12, 'defensa.intercepciones': 8, 'defensa.entradas': 5, 'fisico.fuerza': -6, 'defensa.duelosAereos': -6 }, [178, 188]),
    A('CENTRAL_AGRESIVO', 1.5, { 'defensa.entradas': 12, 'defensa.marcaje': 8, 'fisico.fuerza': 6, 'pase.paseCorto': -6, 'defensa.colocacion': -4 })
  ],
  LD: [
    A('LATERAL_ESTANDAR', 3),
    A('LATERAL_OFENSIVO', 2.5, { 'pase.centros': 12, 'habilidad.regate': 8, 'fisico.velocidad': 8, 'fisico.resistencia': 8, 'defensa.marcaje': -10, 'defensa.colocacion': -10 }),
    A('LATERAL_DEFENSIVO', 2, { 'defensa.marcaje': 10, 'defensa.entradas': 10, 'defensa.colocacion': 8, 'fisico.fuerza': 6, 'pase.centros': -12, 'habilidad.regate': -8 }),
    A('LATERAL_COMPLETO', 1.5, { 'fisico.resistencia': 10, 'pase.paseCorto': 6, 'pase.centros': 6, 'defensa.entradas': 4 })
  ],
  CAD: [
    A('CARRILERO_ESTANDAR', 3),
    A('CARRILERO_ATACANTE', 2.5, { 'pase.centros': 12, 'habilidad.regate': 10, 'fisico.velocidad': 8, 'tiro.tiroLejano': 6, 'defensa.marcaje': -8, 'defensa.colocacion': -8 }),
    A('CARRILERO_EQUILIBRADO', 2, { 'fisico.resistencia': 10, 'defensa.entradas': 6, 'pase.paseCorto': 6 })
  ],
  MCD: [
    A('PIVOTE_ESTANDAR', 3),
    A('PIVOTE_RECUPERADOR', 2.5, { 'defensa.entradas': 12, 'defensa.intercepciones': 10, 'defensa.marcaje': 8, 'mental.agresividad': 10, 'pase.paseCorto': -4 }),
    A('PIVOTE_ORGANIZADOR', 2, { 'pase.paseCorto': 10, 'pase.paseLargo': 12, 'pase.vision': 12, 'habilidad.controlBalon': 8, 'defensa.entradas': -6, 'fisico.fuerza': -6 }),
    A('PIVOTE_FISICO', 1.5, { 'fisico.fuerza': 12, 'defensa.duelosAereos': 12, 'fisico.resistencia': 10, 'fisico.salto': 8, 'habilidad.regate': -8 }, [184, 194])
  ],
  MC: [
    A('MC_ESTANDAR', 3),
    A('MC_CREADOR', 2.5, { 'pase.vision': 12, 'pase.paseCorto': 10, 'pase.paseLargo': 10, 'habilidad.controlBalon': 8, 'defensa.entradas': -8 }),
    A('MC_BOX_TO_BOX', 2.5, { 'fisico.resistencia': 14, 'tiro.tiroLejano': 8, 'defensa.entradas': 6, 'fisico.fuerza': 6, 'defensa.marcaje': 4 }),
    A('MC_LLEGADOR', 1.5, { 'habilidad.desmarques': 12, 'tiro.definicion': 10, 'tiro.potenciaTiro': 8, 'tiro.tiroLejano': 8, 'defensa.marcaje': -6 })
  ],
  MCO: [
    A('MEDIAPUNTA_ESTANDAR', 3),
    A('MEDIAPUNTA_CREADOR', 2.5, { 'pase.vision': 14, 'pase.paseCorto': 8, 'habilidad.regate': 6, 'fisico.fuerza': -6 }),
    A('MEDIAPUNTA_ANOTADOR', 2, { 'tiro.definicion': 12, 'tiro.tiroLejano': 12, 'habilidad.desmarques': 10, 'pase.vision': -4 }),
    A('MEDIAPUNTA_REGATEADOR', 2, { 'habilidad.regate': 14, 'habilidad.controlBalon': 10, 'fisico.agilidad': 8, 'fisico.fuerza': -8 }, [168, 178])
  ],
  MD: [
    A('BANDA_ESTANDAR', 3),
    A('EXTREMO_INTERIOR', 2, { 'tiro.tiroLejano': 8, 'tiro.definicion': 10, 'habilidad.desmarques': 8, 'pase.centros': -8 }),
    A('BANDA_CENTRADOR', 2.5, { 'pase.centros': 14, 'pase.paseLargo': 6, 'fisico.resistencia': 8, 'habilidad.regate': 4 }),
    A('BANDA_TRABAJADOR', 2, { 'fisico.resistencia': 14, 'defensa.entradas': 8, 'defensa.marcaje': 6, 'habilidad.regate': -6 })
  ],
  ED: [
    A('EXTREMO_ESTANDAR', 3),
    A('EXTREMO_REGATEADOR', 2.5, { 'habilidad.regate': 12, 'habilidad.controlBalon': 8, 'fisico.agilidad': 8, 'fisico.fuerza': -6 }, [166, 177]),
    A('EXTREMO_VELOCISTA', 2, { 'fisico.velocidad': 12, 'fisico.aceleracion': 10, 'pase.centros': 6, 'tiro.definicion': -4 }),
    A('EXTREMO_GOLEADOR', 2, { 'tiro.definicion': 12, 'tiro.potenciaTiro': 8, 'habilidad.desmarques': 10, 'pase.centros': -8 }),
    A('EXTREMO_CENTRADOR', 1.5, { 'pase.centros': 14, 'pase.paseCorto': 6, 'pase.vision': 8, 'tiro.definicion': -6 })
  ],
  SD: [
    A('SEGUNDO_DELANTERO_ESTANDAR', 3),
    A('SEGUNDO_DELANTERO_CREADOR', 2.5, { 'pase.vision': 12, 'pase.paseCorto': 10, 'habilidad.controlBalon': 8, 'tiro.definicion': -4 }),
    A('SEGUNDO_DELANTERO_GOLEADOR', 2.5, { 'tiro.definicion': 8, 'habilidad.desmarques': 10, 'tiro.tiroLejano': 6 }),
    A('SEGUNDO_DELANTERO_REGATEADOR', 1.5, { 'habilidad.regate': 12, 'fisico.agilidad': 8, 'fisico.fuerza': -6 })
  ],
  DC: [
    A('DELANTERO_ESTANDAR', 3),
    A('DELANTERO_REMATADOR', 2.5, { 'tiro.definicion': 12, 'habilidad.desmarques': 10, 'mental.composturaBajoPresion': 8, 'fisico.fuerza': -4 }),
    A('DELANTERO_POTENTE', 2, { 'fisico.fuerza': 12, 'tiro.remateCabeza': 14, 'defensa.duelosAereos': 14, 'tiro.potenciaTiro': 8, 'fisico.velocidad': -6, 'habilidad.regate': -8 }, [188, 198]),
    A('DELANTERO_MOVIL', 2, { 'fisico.velocidad': 10, 'fisico.aceleracion': 6, 'habilidad.regate': 8, 'habilidad.desmarques': 12, 'fisico.fuerza': -8 }, [174, 184]),
    A('DELANTERO_REFERENTE', 1.5, { 'habilidad.controlBalon': 10, 'pase.paseCorto': 10, 'pase.vision': 8, 'tiro.definicion': 4, 'fisico.velocidad': -6 }, [184, 194])
  ]
};
ARQUETIPOS.LI = ARQUETIPOS.LD; ARQUETIPOS.CAI = ARQUETIPOS.CAD; ARQUETIPOS.MI = ARQUETIPOS.MD; ARQUETIPOS.EI = ARQUETIPOS.ED;

module.exports = { ARQUETIPOS, ALTURA_BASE };
