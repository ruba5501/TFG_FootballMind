const mongoose = require('mongoose');

// ----- Carrera del mánager (ver service/carreraManager.js) -----

// Oferta formal de un club al entrenador del usuario
const ofertaCarreraSchema = new mongoose.Schema({
  club: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', required: true },
  clubNombre: String,
  tipo: { type: String, enum: ['oferta', 'crisis'], default: 'oferta' },   // 'crisis' = el club destituyó a su técnico para ficharte
  salario: Number,
  anios: Number,
  presupuestoTraspasos: Number,                                             // foto del club en el momento de la oferta
  presupuestoSalarios: Number,
  motivo: String,
  estado: {
    type: String,
    enum: ['pendiente', 'aceptada', 'rechazada', 'caducada', 'cubierta', 'descartada'],
    default: 'pendiente'
  },
  fechaCreacion: Date,
  fechaLimite: Date,
  fechaResolucion: Date
});

// Destino que se muestra en la pantalla obligatoria de rescate tras un despido
const opcionRescateSchema = new mongoose.Schema({
  club: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', required: true },
  clubNombre: String,
  reputacion: Number,
  division: Number,
  ligaNombre: String,
  salario: Number,
  anios: Number,
  presupuestoTraspasos: Number,
  presupuestoSalarios: Number,
  forzada: { type: Boolean, default: false }                                // true = vacante creada destituyendo al técnico IA
}, { _id: false });

const partidaSchema = new mongoose.Schema({
  usuarioId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  nombrePartida: {
    type: String,
    required: true
  },
  // CAMBIO: Ahora es ObjectId con referencia al modelo Club
  clubSeleccionado: {
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Club', 
    required: true
  },
  // CAMBIO: Añadimos el campo que faltaba con referencia al modelo Empleado
  entrenadorId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Empleado',
    required: true
  },
  fechaCreacion: {
    type: Date,
    default: Date.now
  },
  fechaActual: { 
    type: Date, 
    default: new Date(2025, 6, 1)
  },
  ultimaActualizacion: {
    type: Date,
    default: Date.now
  },
  estadoJuego: {
    type: Object,
    default: {}
  },

  // ----- NUEVO: carrera del mánager -----
  confianzaDirectiva: { type: Number, min: 0, max: 100, default: 70 },
  carrera: {
    ultimaRevisionConfianza: { type: Date, default: null },   // cadencia semanal (se reclama de forma atómica)
    ultimaGeneracionOfertas: { type: Date, default: null },   // cadencia semanal
    ultimoCambioClub: { type: Date, default: null },
    contratadoDesde: { type: Date, default: null },           // periodo de gracia: no se despide a un técnico recién llegado
    temporadaEvaluada: { type: Number, default: null },       // evita evaluar dos veces el cierre de una temporada
    ultimoTituloFecha: { type: Date, default: null },
    titulosTotales: { type: Number, default: null },          // suma de Club.historialTitulos en la última comprobación
    desglose: { type: mongoose.Schema.Types.Mixed, default: null },   // por qué está la confianza donde está (para la vista)
    ofertas: [ofertaCarreraSchema],
    candidaturas: [{
      _id: false,
      club: { type: mongoose.Schema.Types.ObjectId, ref: 'Club' },
      clubNombre: String,
      fecha: Date,
      aceptada: Boolean,
      puntuacion: Number
    }],
    despidoPendiente: {
      activo: { type: Boolean, default: false },
      tipo: { type: String, enum: ['mitad', 'final', null], default: null },
      fecha: { type: Date, default: null },
      motivo: { type: String, default: '' },
      clubAnterior: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', default: null },
      clubAnteriorNombre: { type: String, default: '' },
      opciones: [opcionRescateSchema]
    },
    historial: [{
      _id: false,
      fecha: Date,
      tipo: { type: String, enum: ['fichaje', 'candidatura', 'oferta', 'despido', 'rescate', 'renovacion'] },
      club: { type: mongoose.Schema.Types.ObjectId, ref: 'Club' },
      clubNombre: String,
      detalle: String
    }]
  }
});

module.exports = mongoose.model('Partida', partidaSchema);
