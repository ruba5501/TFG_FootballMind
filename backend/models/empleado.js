const mongoose = require('mongoose');

const TIPOS = [
  'entrenadorPrincipal', 'segundoEntrenador', 'preparadorFisico', 'preparadorTecnico', 'preparadorTactico',
  'preparadorPorteros', 'psicologo', 'medico', 'fisio', 'ojeador', 'jefeOjeadores',
  'directorDeportivo', 'directorFinanciero'
];
// La cantera ya no tiene roles propios: el staff del FILIAL (clubActual = filial._id) usa los mismos tipos que el de un club
// (entrenadorPrincipal, segundoEntrenador, preparadores, médico, fisio, ojeador). Los directivos son exclusivos del club matriz.

const empleadoSchema = new mongoose.Schema({
  partidaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Partida', required: true, index: true },
  nombre: { type: String, required: true, trim: true },
  edad: { type: Number, min: 18, max: 80, required: true },
  fechaNacimiento: { type: Date, default: null },
  nacionalidad: { type: String, required: true, trim: true },
  bandera: { type: String, trim: true, default: null },
  idiomas: [{ type: String }],
  estado: { type: String, enum: ['libre', 'enMision', 'jubilado'], default: 'libre' },
  paisDestino: { type: String, default: null },
  fechaRegreso: { type: Date, default: null },
  fechaInicioMision: { type: Date, default: null },                       // la fija la ruta /ojeador/enviar-ojeador (antes se descartaba por no estar en el schema)
  salario: { type: Number, default: 0 },
  finContrato: { type: Date, required: true },
  clausulaRescision: { type: Number, default: 0 },
  tipo: { type: String, enum: TIPOS, required: true },
  clubActual: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', default: null },
  // Si el empleado es un exjugador reconvertido: el Jugador del que procede (estadoClub 'retirado')
  jugadorOrigenId: { type: mongoose.Schema.Types.ObjectId, ref: 'Jugador', default: null },
  fechaJubilacion: { type: Date, default: null },

  // ----- NUEVO MODELO -----
  reputacion: { type: Number, min: 0, max: 100, default: 50 },        // prestigio personal (≠ reputación del club)
  licencia: { type: String, enum: ['sinLicencia', 'C', 'B', 'A', 'Pro', null], default: null },
  carrera: {
    exJugador: { type: Boolean, default: false },
    nivel: { type: String, enum: ['ninguna', 'semiprofesional', 'profesional', 'elite'], default: 'ninguna' }
  },
  personalidad: {
    profesionalidad: { type: Number, min: 0, max: 100, default: 50 },
    ambicion: { type: Number, min: 0, max: 100, default: 50 },
    lealtad: { type: Number, min: 0, max: 100, default: 50 },
    temperamento: { type: Number, min: 0, max: 100, default: 50 },
    presion: { type: Number, min: 0, max: 100, default: 50 },
    adaptabilidad: { type: Number, min: 0, max: 100, default: 50 },
    etiqueta: { type: String, default: 'Equilibrado' }
  },
  // Ficha específica del rol (ver config/roles.js: cada atributo tiene un efecto definido en el juego).
  // Incluye calidad, experiencia, perfil/etiqueta y, según rol: estiloPreferido, filosofia, regionEspecialidad, paisesConocidos...
  ficha: { type: mongoose.Schema.Types.Mixed, default: {} },

  // ----- MEJORA DEL ENTRENADOR DEL USUARIO (puntos que se ganan al cerrar cada temporada; ver service/mejoraEntrenador.js) -----
  puntosMejora: { type: Number, min: 0, default: 0 },
  historialMejoras: [{
    _id: false,
    anio: { type: Number, required: true },
    puntos: { type: Number, default: 0 },
    motivo: { type: String, default: '' },
    posicion: { type: Number, default: null },
    posicionEsperada: { type: Number, default: null },
    campeon: { type: Boolean, default: false },
    fecha: { type: Date, default: Date.now }
  }],

  // ----- LEGACY (derivado de `ficha`; mantenido para no romper el resto del juego. Elimínalo cuando migres) -----
  atributos: {
    nivelFisico: { type: Number, min: 0, max: 100, default: 0 },
    nivelTecnico: { type: Number, min: 0, max: 100, default: 0 },
    nivelTactico: { type: Number, min: 0, max: 100, default: 0 },
    nivelPortero: { type: Number, min: 0, max: 100, default: 0 },
    nivelPsicologico: { type: Number, min: 0, max: 100, default: 0 },
    nivelMedico: { type: Number, min: 0, max: 100, default: 0 },
    nivelRecuperacion: { type: Number, min: 0, max: 100, default: 0 },
    nivelPrevencionLesiones: { type: Number, min: 0, max: 100, default: 0 },
    nivelDeteccion: { type: Number, min: 0, max: 100, default: 0 },
    regionEspecialidad: { type: String, trim: true },
    nivelCantera: { type: Number, min: 0, max: 100, default: 0 },
    motivacion: { type: Number, min: 0, max: 100, default: 0 },
    desarrolloJovenes: { type: Number, min: 0, max: 100, default: 0 },
    reputacion: { type: Number, min: 0, max: 100, default: 0 },
    experiencia: { type: Number, min: 0, max: 100, default: 0 },
    estiloJuego: {
      type: String,
      enum: ['TIKI-TAKA', 'CONTRAATAQUE', 'AUTOBÚS', 'BALÓN LARGO', 'PRESIÓN ALTA', 'JUEGO POR BANDAS', 'PONER CENTROS', 'ESTÁNDAR'],
      default: 'ESTÁNDAR'
    },
    mentalidad: { type: String, enum: ['MUY_DEFENSIVA', 'DEFENSIVA', 'EQUILIBRADA', 'OFENSIVA', 'ULTRA_OFENSIVA'], default: 'EQUILIBRADA' }
  }
});

empleadoSchema.index({ partidaId: 1, clubActual: 1, tipo: 1 });
// Idempotencia: un Jugador solo puede reconvertirse una vez por partida
empleadoSchema.index(
  { partidaId: 1, jugadorOrigenId: 1 },
  { unique: true, partialFilterExpression: { jugadorOrigenId: { $type: 'objectId' } } }
);

module.exports = mongoose.model('Empleado', empleadoSchema);
module.exports.TIPOS = TIPOS;
