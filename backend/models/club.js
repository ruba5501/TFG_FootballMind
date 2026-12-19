const mongoose = require('mongoose');

// ----- Economía: contrato de patrocinio vigente -----
const contratoPatrocinio = new mongoose.Schema({
  id: String,
  patrocinador: String,
  ranura: { type: String, enum: ['principal', 'secundario'] },
  perfil: { type: String, enum: ['seguro', 'objetivos', 'corto', 'largo'] },
  fijoAnual: Number,
  bonus: [{ _id: false, clave: { type: String, enum: ['liga', 'europa', 'permanencia', 'copa'] }, importe: Number }],
  inicio: Date,
  fin: Date
}, { _id: false });
const num = () => ({ type: Number, default: 0 });
const lineasIngresos = () => ({ television: num(), patrocinio: num(), entradas: num(), merchandising: num(), premios: num(), inyeccion: num() });
const lineasGastos = () => ({ sueldos: num(), mantenimiento: num(), operativos: num(), deuda: num(), amortizacion: num(), impuestos: num() });
const nivelInfra = () => ({ type: Number, min: 0, max: 3, default: 1 });   // 0 recorte · 1 mínimo · 2 mejora · 3 intensiva
const progreso = () => ({ type: Number, min: -100, max: 100, default: 0 });

const clubSchema = new mongoose.Schema({
  partidaId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Partida',
    required: true,
    index: true
  },
  nombre: { type: String, required: true, trim: true },
  ciudad: { type: String, required: true, trim: true },
  pais: { type: String, required: true, trim: true },
  estadio: { type: mongoose.Schema.Types.ObjectId, ref: 'Estadio', required: false },
  competiciones: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Competicion', required: true }],
  division: { type: Number, default: 1 },

  // El JSON usa `id`, pero en Mongoose `id` es un virtual reservado: se guarda como `slug`.
  slug: { type: String, required: true, trim: true },                      // 'real-madrid', estable y único por partida
  federacion: { type: String, trim: true },                                // pirámide a la que pertenece (distinta de `pais` en Mónaco/Gales)
  ligaId: { type: String, default: null },                                 // clave de ligas.json ('esp-1'); null = sin liga doméstica aún
  liga: { type: mongoose.Schema.Types.ObjectId, ref: 'Competicion', default: null }, // su competición de liga en esta partida
  rangoLiga: { type: Number, min: 1, default: null },                      // 1 = mejor club de su liga (dato curado)

  esFilial: { type: Boolean, default: false },
  clubMatriz: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', default: null },
  // Cantera "virtual": filial que NO compite en ninguna liga y solo guarda canteranos de su club matriz (ver canterasVirtuales.js)
  esCanteraVirtual: { type: Boolean, default: false },

  presupuestoTraspasos: { type: Number, default: 0 },
  presupuestoSalarios: { type: Number, default: 0 },
  deuda: { type: Number, default: 0 },                                     // NUEVO
  propiedad: {                                                             // NUEVO
    type: String,
    enum: ['socios', 'sad', 'inversor', 'club-estado'],
    default: 'socios'
  },
  // Obligaciones de mercado: las paga ESTE club
  pagosPendientes: [{
    _id: false,
    fecha: Date,
    importe: Number,
    aClub: { type: mongoose.Schema.Types.ObjectId, ref: 'Club' },
    concepto: String                                                       // 'plazo' | 'variable'
  }],
  variablesPendientes: [{
    _id: false,
    jugador: { type: mongoose.Schema.Types.ObjectId, ref: 'Jugador' },
    aClub: { type: mongoose.Schema.Types.ObjectId, ref: 'Club' },
    tipo: { type: String, enum: ['partidos', 'goles'] },
    umbral: Number,
    importe: Number,
    fechaRevision: Date
  }],
  ingresos: {
    entradas: { type: Number, default: 0 },
    television: { type: Number, default: 0 },
    merchandising: { type: Number, default: 0 },
    patrocinio: { type: Number, default: 0 }                               // NUEVO
  },

  // Economía (services de finanzas). La caja es `presupuestoTraspasos`.
  finanzas: {
    ultimoMes: { type: String, default: null },        // 'AAAA-MM' ya liquidado
    temporada: { type: Number, default: null },
    premioLiga: { type: String, default: null },        // último premio de liga cobrado (evita repetirlo)
    bonusLiga: { type: String, default: null },         // último bonus de patrocinio de liga cobrado
    modelo: { type: Number, default: 1 },               // 2 = modelo económico actual (economiaClub.js)
    repRef: Number, divisionRef: Number,                // referencias para el crecimiento anual de ingresos
    ocupacionRef: Number,                               // ocupación con precio "Equilibrado" al calibrar
    base: { television: Number, patrocinio: Number, entradas: Number, merchandising: Number },
    ingresos: lineasIngresos(),                         // acumulado de la temporada
    gastos: lineasGastos(),
    mes: { ingresos: lineasIngresos(), gastos: lineasGastos() },   // último mes liquidado

    // Decisiones del presidente
    tarifas: {
      entradas: { type: Number, min: 1, max: 5, default: 3 },
      merchandising: { type: Number, min: 1, max: 5, default: 3 },
      cambio: { entradas: String, merchandising: String }          // 'AAAA-MM' del último cambio (enfriamiento)
    },
    inversion: { entrenamiento: nivelInfra(), cantera: nivelInfra(), estadio: nivelInfra() },
    progresoInfra: { entrenamiento: progreso(), cantera: progreso(), estadio: progreso() },
    patrocinio: { principal: { type: contratoPatrocinio, default: null }, secundario: { type: contratoPatrocinio, default: null } },
    ofertasPatrocinio: { temporada: Number, lista: [mongoose.Schema.Types.Mixed] },
    inyectado: { temporada: Number, importe: num() },  // capital aportado por la propiedad esta temporada
    reasignado: { temporada: Number, importe: num() }  // dinero pasado de salarios a fichajes esta temporada
  },

  plantilla: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Jugador' }],
  empleados: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Empleado' }],

  infraestructuras: {
    entrenamiento: { type: Number, min: 1, max: 5, default: 1 },
    cantera: { type: Number, min: 1, max: 5, default: 1 },
    estadio: { type: Number, min: 1, max: 5, default: 3 }                  // NUEVO
  },

  // --- NUEVO: afición, perfil de gestión y rivalidades ---
  aficion: {
    ocupacionMedia: { type: Number, min: 0, max: 1, default: 0 },
    asistenciaMedia: { type: Number, default: 0 },
    abonados: { type: Number, default: 0 },
    socios: { type: Number, default: 0 },
    moral: { type: Number, min: 0, max: 100, default: 60 }   // ambiente del entorno
  },
  filosofiaFichajes: {
    type: String,
    enum: ['cantera', 'estrellas', 'jovenes_promesas', 'veteranos', 'equilibrada'],
    default: 'equilibrada'
  },
  expectativas: {
    posicionEsperada: { type: Number, default: null },
    paciencia: { type: Number, min: 0, max: 100, default: 50 }
  },
  rivalidades: [{
    _id: false,
    club: { type: mongoose.Schema.Types.ObjectId, ref: 'Club' },
    intensidad: { type: Number, min: 1, max: 3 }                           // 1 rivalidad, 2 derbi, 3 clásico histórico
  }],

  escudo: { type: String, trim: true, default: null }, // URL
  popularidad: { type: Number, min: 0, max: 100, default: 0 },
  reputacion: { type: Number, min: 0, max: 100, default: 0 },

  historialTitulos: [
    {
      competicion: { type: String, required: true },
      cantidad: { type: Number, default: 0 },
      trofeo: { type: String, trim: true, default: null } // URL
    }
  ],
  statsTemporada: [
    {
      competicionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Competicion' },
      pj: { type: Number, default: 0 },
      pg: { type: Number, default: 0 },
      pe: { type: Number, default: 0 },
      pp: { type: Number, default: 0 },
      gf: { type: Number, default: 0 },
      gc: { type: Number, default: 0 },
      puntos: { type: Number, default: 0 },
      eliminado: { type: Boolean, default: false }
    }
  ],
  tactica: {
    formacion: { type: String, default: '4-3-3' },
    estiloJuego: {
      type: String,
      enum: ['TIKI-TAKA', 'CONTRAATAQUE', 'AUTOBÚS', 'BALÓN LARGO', 'PRESIÓN ALTA', 'JUEGO POR BANDAS', 'PONER CENTROS', 'ESTÁNDAR'],
      default: 'ESTÁNDAR'
    },
    mentalidad: {
      type: String,
      enum: ['MUY_DEFENSIVA', 'DEFENSIVA', 'EQUILIBRADA', 'OFENSIVA', 'ULTRA_OFENSIVA'],
      default: 'EQUILIBRADA'
    },
    titulares: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Jugador' }],
      validate: [v => v.length <= 11, 'No pueden haber más de 11 titulares']
    },
    suplentes: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Jugador' }],
      validate: [v => v.length <= 13, 'El banquillo no puede superar los 13 jugadores']
    },
    reservas: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Jugador' }],
    capitan: { type: mongoose.Schema.Types.ObjectId, ref: 'Jugador', default: null },
    penaltis: { type: mongoose.Schema.Types.ObjectId, ref: 'Jugador', default: null },
    faltasIzquierda: { type: mongoose.Schema.Types.ObjectId, ref: 'Jugador', default: null },
    faltasDerecha: { type: mongoose.Schema.Types.ObjectId, ref: 'Jugador', default: null },
    faltasLejanas: { type: mongoose.Schema.Types.ObjectId, ref: 'Jugador', default: null },
    cornersIzquierda: { type: mongoose.Schema.Types.ObjectId, ref: 'Jugador', default: null },
    cornersDerecha: { type: mongoose.Schema.Types.ObjectId, ref: 'Jugador', default: null }
  },
  listaObjetivos: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Jugador' }],
  listaObjetivosEmpleados: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Empleado' }]

}, {
  collection: 'clubes'
});

clubSchema.index({ partidaId: 1, slug: 1 }, { unique: true });
clubSchema.index({ partidaId: 1, ligaId: 1, rangoLiga: 1 });

module.exports = mongoose.model('Club', clubSchema);