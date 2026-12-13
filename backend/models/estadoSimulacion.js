const mongoose = require('mongoose');

// Evita procesar dos veces el mismo día o el mismo partido (doble clic, reintentos tras un error).
const schema = new mongoose.Schema({
  partidaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Partida', required: true, unique: true },
  ultimoDia: { type: Date, default: null },
  partidosProcesados: [{ type: mongoose.Schema.Types.ObjectId }]
});

module.exports = mongoose.model('EstadoSimulacion', schema);
