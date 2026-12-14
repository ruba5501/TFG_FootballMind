const mongoose = require('mongoose');

/**
 * Radar de ojeo de un club. Un documento = un informe entregado al club:
 *  - tipo 'mision':        resultado de una misión de un ojeador / ojeadorCantera / jefeOjeadores que vuelve a casa.
 *  - tipo 'oportunidades': informe mensual automático del jefe de ojeadores (contratos < 6 meses, transferibles, libres).
 *
 * Los atributos del jugador NO se guardan aquí: ya son visibles en su ficha. El informe solo apunta al jugador y explica por qué
 * se recomienda (afinidad 0-100 y motivos), más una foto mínima del momento (valoración/potencial/club) para ver cómo evoluciona.
 */
const hallazgoSchema = new mongoose.Schema({
  jugador: { type: mongoose.Schema.Types.ObjectId, ref: 'Jugador', required: true },
  tipo: {
    type: String,
    enum: ['existente', 'libreNuevo', 'juvenilExistente', 'juvenilNuevo', 'oportunidad'],
    required: true
  },
  afinidad: { type: Number, min: 0, max: 100, default: 0 },          // ajuste al club (nivel, necesidad, presupuesto) o potencial si es promesa
  motivos: [{ type: String }],                                        // 'necesidad', 'refuerzo', 'presupuesto', 'prometedor', 'nivelAdecuado', 'contratoCorto', 'transferible', 'libre'
  incorporado: { type: Boolean, default: false },                     // juvenilNuevo: ya fichado a prueba en la cantera del club
  clubId: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', default: null },   // dónde jugaba al ser visto (null = libre)
  valoracion: { type: Number, default: 0 },
  potencial: { type: Number, default: 0 }
}, { _id: false });

const informeOjeoSchema = new mongoose.Schema({
  partidaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Partida', required: true, index: true },
  clubId: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', required: true },
  tipo: { type: String, enum: ['mision', 'oportunidades'], required: true },
  ojeadorTipo: { type: String, enum: ['ojeador', 'ojeadorCantera', 'jefeOjeadores'], required: true },
  empleadoId: { type: mongoose.Schema.Types.ObjectId, ref: 'Empleado', default: null },
  empleadoNombre: { type: String, default: null },                    // por si el empleado es despedido después
  paisDestino: { type: String, default: null },                       // null en 'oportunidades' (alcance global)
  fecha: { type: Date, required: true },                              // fecha de JUEGO en que se entrega
  fechaInicioMision: { type: Date, default: null },
  duracionMeses: { type: Number, default: null },
  periodo: { type: String, default: null },                           // 'YYYY-MM' para 'oportunidades' (uno por club y mes)
  bonus: {
    idioma: { type: Boolean, default: false },
    region: { type: Boolean, default: false },
    paisConocido: { type: Boolean, default: false },
    total: { type: Number, default: 0 }
  },
  nivelDeteccion: { type: Number, default: 0 },                       // del ojeador en el momento de la misión
  criterio: { type: Number, min: 0, max: 100, default: 0 },           // lo acertado de la selección (precisión + bonus + duración)
  hallazgos: [hallazgoSchema],
  leido: { type: Boolean, default: false },
  archivado: { type: Boolean, default: false }
}, { timestamps: true, collection: 'informesOjeo' });

informeOjeoSchema.index({ partidaId: 1, clubId: 1, fecha: -1 });
informeOjeoSchema.index({ partidaId: 1, empleadoId: 1, fecha: -1 });
// Un solo informe mensual por club y mes (idempotencia del procesador diario)
informeOjeoSchema.index(
  { partidaId: 1, clubId: 1, periodo: 1 },
  { unique: true, partialFilterExpression: { tipo: 'oportunidades', periodo: { $type: 'string' } } }
);
// Una misión solo se informa una vez
informeOjeoSchema.index(
  { partidaId: 1, empleadoId: 1, fechaInicioMision: 1 },
  { unique: true, partialFilterExpression: { tipo: 'mision', fechaInicioMision: { $type: 'date' } } }
);

module.exports = mongoose.model('InformeOjeo', informeOjeoSchema);
