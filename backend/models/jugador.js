const mongoose = require('mongoose');

const jugadorSchema = new mongoose.Schema({
  partidaId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Partida', 
    required: true,
    index: true 
  },
  nombre: { type: String, required: true, trim: true },
  dorsal: { type: Number, min: 1, max: 99 },
  edad: { type: Number, required: true },
  nacionalidad: String,
  bandera: { type: String, default: null },
  fechaNacimiento: { type: Date, default: null },   // fuente de verdad de la edad; `edad` se mantiene como caché
  idiomas: [{ type: String }],
  altura: Number,
  peso: Number,

  posicionPrincipal: {
    type: String,
    enum: [
      'POR',       
      'LD', 'LI', 'DFC', 'CAD', 'CAI', 
      'MCD', 'MC', 'MCO', 'MD', 'MI', 
      'ED', 'EI', 'DC', 'SD'         
    ],
    required: true
  },

  posicionesSecundarias: [{
    type: String,
    enum: [
      'LD', 'LI', 'DFC', 'CAD', 'CAI', 
      'MCD', 'MC', 'MCO', 'MD', 'MI', 
      'ED', 'EI', 'DC', 'SD'
    ]
  }],

  // Mapa { POS: 8-20 } con la familiaridad del jugador en cada posición (20 = natural)
  familiaridadPosiciones: { type: mongoose.Schema.Types.Mixed, default: {} },
  // Arquetipo de juego (p. ej. CENTRAL_SALIDA_BALON). Visible para el jugador/ojeadores
  perfil: { type: String, default: null },

  rolEquipo: {
    type: String,
    enum: ['clave', 'importante', 'suplente', 'reserva', 'promesa'],
    required: true,
    default: 'suplente'
  },

  piernaBuena: { type: String, enum: ['izquierda', 'derecha'], required: true },
  piernaMala: { type: Number, min: 0, max: 5, default: 0 },
  versatilidad: { type: Number, min: 0, max: 5, default: 0 },

  // Hidden por defecto en el juego hasta que el scouting/convivencia los revele (0-100)
  personalidad: {
    profesionalidad: { type: Number, min: 0, max: 100, default: 50 },
    ambicion: { type: Number, min: 0, max: 100, default: 50 },
    lealtad: { type: Number, min: 0, max: 100, default: 50 },
    temperamento: { type: Number, min: 0, max: 100, default: 50 },
    presion: { type: Number, min: 0, max: 100, default: 50 },
    adaptabilidad: { type: Number, min: 0, max: 100, default: 50 },
    etiqueta: { type: String, default: 'Equilibrado' }
  },
  consistencia: { type: Number, min: 0, max: 100, default: 50 },   // regularidad de rendimiento partido a partido
  lesiones: {
    propension: { type: Number, min: 0, max: 100, default: 45 },   // probabilidad relativa de lesionarse
    recuperacion: { type: Number, min: 0, max: 100, default: 55 }, // velocidad de recuperación
    historial: [{ type: mongoose.Schema.Types.Mixed }]
  },
  // Parámetros de la curva de progresión de ESTE jugador (los usa services/progresion.js)
  desarrollo: {
    ritmo: { type: String, enum: ['precoz', 'normal', 'tardio'], default: 'normal' },
    edadPico: { type: Number, default: 27 },
    edadDeclive: { type: Number, default: 31 },
    volatilidad: { type: Number, default: 1 }
  },

  valorMercado: Number,
  salario: Number,
  finContrato: { type: Date, default: null },
  fechaFinContratoOriginal: { type: Date, default: null },
  valoracion: { type: Number, min: 0, max: 100, default: 0 },
  potencial: { type: Number, min: 0, max: 100, default: 0 },

  clubActual: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', default: null }, // null = agente libre
  convocatoria: {
    clubId: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', default: null },
    desde: { type: Date, default: null },
    expira: { type: Date, default: null },
    partidosRestantes: { type: Number, default: 0 }
  },
  agenteLibreDesde: { type: Date, default: null },
  fechaUltimoFichaje: { type: Date, default: null },

  // Cesión vigente (clubActual = cesionario, clubPropietario = dueño del contrato)
  clubPropietario: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', default: null },
  cesion: {
    hasta: { type: Date, default: null },
    porcentajeSueldo: { type: Number, min: 0, max: 100, default: null }, // lo que paga el cesionario
    opcionCompra: { type: Number, default: 0 },
    compraObligatoria: { type: Boolean, default: false },
    sinAjusteSalarial: { type: Boolean, default: false } // cesiones anteriores a este motor
  },

  // Derechos de antiguos clubes sobre el jugador
  derechosVenta: [{ _id: false, club: { type: mongoose.Schema.Types.ObjectId, ref: 'Club' }, porcentaje: Number }],
  recompra: {
    club: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', default: null },
    precio: { type: Number, default: 0 },
    hasta: { type: Date, default: null }
  },

  ambicion: { type: Number, min: 0, max: 100, default: 50 }, // peso del proyecto frente al dinero
  estadoClub: {
    type: String,
    enum: ['primerEquipo', 'cantera', 'cedido', 'libre', 'retirado'],
    required: true,
    default: 'primerEquipo'
  },
  
  // ----- Ciclo vital del mundo (service/cicloTemporadaPlantillas.js) -----
  retiroAnunciado: { type: Boolean, default: false },              // anuncia que se retira al acabar la temporada
  fechaRetiro: { type: Date, default: null },                      // cuándo pasó a estadoClub 'retirado'
  mejorValoracion: { type: Number, min: 0, max: 100, default: null }, // pico histórico de `valoracion` (null = usar `valoracion`)
  origenGeneracion: {
    type: String,
    enum: ['inicial', 'cantera', 'libreInicio', 'ojeo'],
    default: 'inicial'
  },

  atributos: {
    habilidad: {
      regate: { type: Number, min: 0, max: 100, default: 0 },
      controlBalon: { type: Number, min: 0, max: 100, default: 0 },
      desmarques: { type: Number, min: 0, max: 100, default: 0 }
    },
    tiro: {
      definicion: { type: Number, min: 0, max: 100, default: 0 },
      potenciaTiro: { type: Number, min: 0, max: 100, default: 0 },
      tiroLejano: { type: Number, min: 0, max: 100, default: 0 },
      lanzamientoFaltas: { type: Number, min: 0, max: 100, default: 0 },
      lanzamientoPenaltis: { type: Number, min: 0, max: 100, default: 0 },
      remateCabeza: { type: Number, min: 0, max: 100, default: 0 }
    },
    pase: {
      paseCorto: { type: Number, min: 0, max: 100, default: 0 },
      paseLargo: { type: Number, min: 0, max: 100, default: 0 },
      vision: { type: Number, min: 0, max: 100, default: 0 },
      centros: { type: Number, min: 0, max: 100, default: 0 }
    },
    defensa: {
      marcaje: { type: Number, min: 0, max: 100, default: 0 },
      entradas: { type: Number, min: 0, max: 100, default: 0 },
      intercepciones: { type: Number, min: 0, max: 100, default: 0 },
      despejes: { type: Number, min: 0, max: 100, default: 0 },
      duelosAereos: { type: Number, min: 0, max: 100, default: 0 },
      colocacion: { type: Number, min: 0, max: 100, default: 0 }
    },
    fisico: {
      velocidad: { type: Number, min: 0, max: 100, default: 0 },
      aceleracion: { type: Number, min: 0, max: 100, default: 0 },
      agilidad: { type: Number, min: 0, max: 100, default: 0 },
      fuerza: { type: Number, min: 0, max: 100, default: 0 },
      resistencia: { type: Number, min: 0, max: 100, default: 0 },
      equilibrio: { type: Number, min: 0, max: 100, default: 0 },
      salto: { type: Number, min: 0, max: 100, default: 0 }
    },
    mental: {
      concentracion: { type: Number, min: 0, max: 100, default: 0 },      
      liderazgo: { type: Number, min: 0, max: 100, default: 0 },
      agresividad: { type: Number, min: 0, max: 100, default: 0 },
      motivacion: { type: Number, min: 0, max: 100, default: 0 },
      composturaBajoPresion: { type: Number, min: 0, max: 100, default: 0 }
    },
    portero: {
      reflejos: { type: Number, min: 0, max: 100, default: 0 },
      paradas: { type: Number, min: 0, max: 100, default: 0 },
      estirada: { type: Number, min: 0, max: 100, default: 0 },
      juegoAereo: { type: Number, min: 0, max: 100, default: 0 },
      unoContraUno: { type: Number, min: 0, max: 100, default: 0 },
      blocaje: { type: Number, min: 0, max: 100, default: 0 },
      saque: { type: Number, min: 0, max: 100, default: 0 },
      comunicacion: { type: Number, min: 0, max: 100, default: 0 },
      penales: { type: Number, min: 0, max: 100, default: 0 }
    }
  },

  estado: {
    forma: { type: Number, default: 100 },
    moral: { type: Number, default: 100 },
    satisfaccion: { type: Number, default: 100 },
    lesion: { type: String, default: null },
    diasBaja: { type: Number, min: 0, default: 0 },          // días reales que faltan
    diasBajaEstimados: { type: Number, min: 0, default: 0 }, // parte médico (puede fallar)
    energia: { type: Number, min: 0, max: 100, default: 100 },
    familiaridadTactica: { type: Number, min: 0, max: 100, default: 50 },
    adaptacion: { type: Number, min: 0, max: 100, default: 100 },
    adaptacionFichaje: { type: Date, default: null },        // último fichaje ya procesado
    sanciones: [{
        competicionId: { type: String }, // 'LIGA', 'CHAMPIONS', 'COPA'
        partidosRestantes: { type: Number, default: 0 } // Cuántos partidos le quedan de castigo
    }],
    rendimiento: { type: Number, default: 80 }
  },

  // XP acumulada por área; cada 100 puntos = +1 en un atributo de esa área
  entrenamiento: {
    xp: {
      fisico: { type: Number, default: 0 },
      tecnico: { type: Number, default: 0 },
      tactico: { type: Number, default: 0 },
      portero: { type: Number, default: 0 }
    },
    // Plan de desarrollo individual (catálogo en config/planesIndividuales.js).
    // 'EQUILIBRADO' = comportamiento clásico. Sin enum a propósito: un id retirado del catálogo se trata como EQUILIBRADO.
    enfoqueRol: { type: String, default: 'EQUILIBRADO', trim: true },
    // Si está activo, una parte de las mejoras técnicas se destina a la pierna mala (ver AJUSTES.probPiernaMala)
    trabajarPiernaMala: { type: Boolean, default: false },
    // Posición cuya familiaridad se entrena con el plan elegido (debe ser una de las posiciones del plan; null = ninguna)
    posicionObjetivo: { type: String, default: null }
  },

  mercado: {
    transferible: { type: Boolean, default: false },
    cedible: { type: Boolean, default: false },
    clausulaRescision: { type: Number, default: 0 },
    descarteDelegado: { type: String, enum: ['traspaso', 'cesion', 'cualquiera', null], default: null },
    ultimaGestion: { type: Date, default: null }
  },

  statsTemporada: [
    {
        competicionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Competicion' },
        pj: { type: Number, default: 0 },
        titular: { type: Number, default: 0 },
        minutos: { type: Number, default: 0 },
        goles: { type: Number, default: 0 },
        asistencias: { type: Number, default: 0 },
        porteriasACero: { type: Number, default: 0 },
        amarillas: { type: Number, default: 0 },
        rojas: { type: Number, default: 0 },
        notaMedia: { type: Number, default: 0 }
    }
  ]
}, { 
  timestamps: true,
  collection: 'jugadores' 
});

jugadorSchema.index({ partidaId: 1, clubActual: 1 });
jugadorSchema.index({ partidaId: 1, finContrato: 1 });
jugadorSchema.index({ partidaId: 1, estadoClub: 1, origenGeneracion: 1 });

module.exports = mongoose.model('Jugador', jugadorSchema);