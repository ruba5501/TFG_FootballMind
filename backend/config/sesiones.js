// cansancio: energía que cuesta (negativo = recupera) · riesgo: de lesión · xp: reparto de lo que mejora
module.exports = {
  descanso:     { nombre: 'Descanso',           cansancio: -3, riesgo: 0,   xp: {} },
  recuperacion: { nombre: 'Recuperación',       cansancio: -6, riesgo: 0,   xp: {} },
  fisico:       { nombre: 'Físico',             cansancio: 8,  riesgo: 1.5, xp: { fisico: 1 } },
  tecnico:      { nombre: 'Técnico',            cansancio: 4,  riesgo: 1,   xp: { tecnico: 1 } },
  tactico:      { nombre: 'Táctico',            cansancio: 3,  riesgo: 0.6, xp: { tactico: 1 } },
  partidillo:   { nombre: 'Partidillo',         cansancio: 6,  riesgo: 1.4, xp: { fisico: 0.3, tecnico: 0.35, tactico: 0.35 } },
  activacion:   { nombre: 'Activación (suave)', cansancio: 1,  riesgo: 0.3, xp: { tactico: 0.3 } }
};
