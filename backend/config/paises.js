'use strict';
/**
 * Ecosistema de países: región, tier de "producción de talento", idiomas, pool de nombres y vínculos históricos.
 * Sustituye a PAISES_ALTOS_EU / MEDIOS / RAROS / MAPEO_REGIONES y a las ramas if/else de obtenerIdentidad.
 *  talento: peso relativo como cantera de futbolistas.  escuela: peso como cantera de entrenadores.
 *  cuotaExtranjeros: multiplicador de la prob. de que un jugador de un club de ese país sea extranjero.
 *  alturaOffset: cm sobre la media global.  economia: factor de liga (salarios/valores).
 */
const P = (tier, region, talento, idiomas, pool, extra = {}) => ({ tier, region, talento, idiomas, pool, cuotaExtranjeros: 1, escuela: 1, alturaOffset: 0, economia: 1, ...extra });
const PAISES = {
  // TOP
  'España': P('TOP', 'europa_sur', 8, ['Español'], 'España', { escuela: 1.5, economia: 1.1, cuotaExtranjeros: 0.9 }),
  'Inglaterra': P('TOP', 'europa_oeste', 7, ['Inglés'], 'Inglaterra', { economia: 1.35, cuotaExtranjeros: 1.2, alturaOffset: 1 }),
  'Italia': P('TOP', 'europa_sur', 5, ['Italiano'], 'Italia', { escuela: 1.6, economia: 1.0 }),
  'Alemania': P('TOP', 'europa_centro', 6, ['Alemán'], 'Alemania', { escuela: 1.5, economia: 1.05, alturaOffset: 1.5 }),
  'Francia': P('TOP', 'europa_oeste', 9, ['Francés'], 'Francia', { escuela: 1.2, economia: 0.95 }),
  'Portugal': P('TOP', 'europa_sur', 5, ['Portugués'], 'Portugal', { escuela: 1.5, economia: 0.7, cuotaExtranjeros: 1.15 }),
  'Brasil': P('TOP', 'sudamerica', 10, ['Portugués'], 'Brasil', { economia: 0.6, cuotaExtranjeros: 0.25, alturaOffset: -1 }),
  'Argentina': P('TOP', 'sudamerica', 7, ['Español'], 'Argentina', { escuela: 1.3, economia: 0.5, cuotaExtranjeros: 0.25 }),
  // MEDIO_ALTO
  'Países Bajos': P('MEDIO_ALTO', 'europa_oeste', 4, ['Neerlandés'], 'Países Bajos', { escuela: 1.5, economia: 0.8, alturaOffset: 3 }),
  'Bélgica': P('MEDIO_ALTO', 'europa_oeste', 3, ['Francés', 'Neerlandés'], 'Francia', { economia: 0.75, alturaOffset: 1.5 }),
  'Croacia': P('MEDIO_ALTO', 'europa_este', 2.5, ['Croata'], 'europa_este', { alturaOffset: 2 }),
  'Marruecos': P('MEDIO_ALTO', 'africa_norte', 3, ['Árabe', 'Francés'], 'arabe', { alturaOffset: -1 }),
  'Noruega': P('MEDIO_ALTO', 'nordicos', 2, ['Noruego'], 'nordicos', { alturaOffset: 2 }),
  'Colombia': P('MEDIO_ALTO', 'sudamerica', 3, ['Español'], 'sudamerica', { economia: 0.4, alturaOffset: -1.5 }),
  'Uruguay': P('MEDIO_ALTO', 'sudamerica', 3, ['Español'], 'sudamerica', { economia: 0.35 }),
  // MEDIO
  'Serbia': P('MEDIO', 'europa_este', 2, ['Serbio'], 'europa_este', { alturaOffset: 2 }),
  'Egipto': P('MEDIO', 'africa_norte', 1.8, ['Árabe'], 'arabe'),
  'Nigeria': P('MEDIO', 'africa_oeste', 3, ['Inglés'], 'africa'),
  'Senegal': P('MEDIO', 'africa_oeste', 3, ['Francés'], 'africa'),
  'Camerún': P('MEDIO', 'africa_oeste', 2, ['Francés'], 'africa'),
  'Costa de Marfil': P('MEDIO', 'africa_oeste', 2.5, ['Francés'], 'africa'),
  'Argelia': P('MEDIO', 'africa_norte', 1.8, ['Árabe', 'Francés'], 'africa'),
  'Ecuador': P('MEDIO', 'sudamerica', 1.8, ['Español'], 'sudamerica', { economia: 0.3 }),
  'México': P('MEDIO', 'norteamerica', 2, ['Español'], 'Mexico', { economia: 0.55, alturaOffset: -2 }),
  'Estados Unidos': P('MEDIO', 'norteamerica', 1.8, ['Inglés'], 'EEUU', { economia: 0.9 }),
  'Dinamarca': P('MEDIO', 'nordicos', 1.8, ['Danés'], 'nordicos', { alturaOffset: 2 }),
  'Suecia': P('MEDIO', 'nordicos', 1.5, ['Sueco'], 'nordicos', { alturaOffset: 2 }),
  'Polonia': P('MEDIO', 'europa_este', 1.8, ['Polaco'], 'europa_este', { alturaOffset: 1.5 }),
  'Chile': P('MEDIO', 'sudamerica', 1.8, ['Español'], 'sudamerica', { economia: 0.35, alturaOffset: -2 }),
  'Turquía': P('MEDIO', 'europa_este', 1.8, ['Turco'], 'europa_este', { economia: 0.55 }),
  'Suiza': P('MEDIO', 'europa_centro', 1.5, ['Alemán', 'Francés'], 'europa_este', { economia: 0.9 }),
  'Rusia': P('MEDIO', 'europa_este', 1.2, ['Ruso'], 'europa_este', { economia: 0.6 }),
  // RARO
  'China': P('RARO', 'asia', 0.3, ['Chino'], 'asia', { alturaOffset: -3, economia: 0.5 }),
  'Corea del Sur': P('RARO', 'asia', 0.8, ['Coreano'], 'asia', { alturaOffset: -2 }),
  'Japón': P('RARO', 'asia', 1, ['Japonés'], 'asia', { alturaOffset: -3, economia: 0.6 }),
  'Grecia': P('RARO', 'europa_sur', 0.8, ['Griego'], 'europa_este'),
  'Australia': P('RARO', 'oceania', 0.6, ['Inglés'], 'Inglaterra', { economia: 0.5 }),
  'Perú': P('RARO', 'sudamerica', 1, ['Español'], 'sudamerica', { economia: 0.25, alturaOffset: -4 }),
  'Venezuela': P('RARO', 'sudamerica', 0.8, ['Español'], 'sudamerica', { economia: 0.2 }),
  'Paraguay': P('RARO', 'sudamerica', 0.8, ['Español'], 'sudamerica', { economia: 0.25 }),
  'Austria': P('RARO', 'europa_centro', 0.8, ['Alemán'], 'europa_este', { alturaOffset: 1 }),
  'Irán': P('RARO', 'asia', 0.5, ['Persa'], 'arabe'),
  'Arabia Saudí': P('RARO', 'asia', 0.4, ['Árabe'], 'arabe', { economia: 1.0 }),
  'Sudáfrica': P('RARO', 'africa_sur', 0.5, ['Inglés'], 'africa'),
  'Ghana': P('RARO', 'africa_oeste', 1.5, ['Inglés'], 'africa'),
  'Rumanía': P('RARO', 'europa_este', 0.6, ['Rumano'], 'europa_este'),
  'Canadá': P('RARO', 'norteamerica', 0.6, ['Inglés', 'Francés'], 'Francia'),
  'Eslovaquia': P('RARO', 'europa_este', 0.4, ['Eslovaco'], 'europa_este'),
  'Eslovenia': P('RARO', 'europa_este', 0.4, ['Esloveno'], 'europa_este'),
  'Bolivia': P('RARO', 'sudamerica', 0.3, ['Español'], 'sudamerica', { economia: 0.15, alturaOffset: -4 }),
  'Bulgaria': P('RARO', 'europa_este', 0.3, ['Búlgaro'], 'europa_este'),
  'Hungría': P('RARO', 'europa_este', 0.4, ['Húngaro'], 'europa_este'),
  'República Checa': P('RARO', 'europa_este', 0.6, ['Checo'], 'europa_este', { alturaOffset: 2 }),
  'Irlanda': P('RARO', 'europa_oeste', 0.6, ['Inglés'], 'Inglaterra')
};

// Alias de entrada (nombres que pueda traer la BD) -> nombre canónico.
const ALIAS = { EEUU: 'Estados Unidos', USA: 'Estados Unidos', Mexico: 'México', 'Peru': 'Perú', 'Republica Checa': 'República Checa', 'Arabia Saudi': 'Arabia Saudí', 'Camerun': 'Camerún', 'Japon': 'Japón', 'Turquia': 'Turquía' };
const normalizarPais = (p) => (PAISES[p] ? p : ALIAS[p] || p);

// Países/territorios no listados arriba: [país base del que heredan pool de nombres y economía, idioma, región].
const SUBNACIONAL = {
  'Gales': ['Inglaterra', 'Inglés', 'europa_oeste'], 'Escocia': ['Inglaterra', 'Inglés', 'europa_oeste'],
  'Irlanda del Norte': ['Inglaterra', 'Inglés', 'europa_oeste'], 'Gibraltar': ['Inglaterra', 'Inglés', 'europa_sur'],
  'Mónaco': ['Francia', 'Francés', 'europa_oeste'], 'Andorra': ['España', 'Español', 'europa_sur'],
  'San Marino': ['Italia', 'Italiano', 'europa_sur'], 'Liechtenstein': ['Suiza', 'Alemán', 'europa_centro'],
  'Luxemburgo': ['Bélgica', 'Francés', 'europa_oeste'], 'Islas Feroe': ['Dinamarca', 'Feroés', 'nordicos'],
  'Islandia': ['Noruega', 'Islandés', 'nordicos'], 'Finlandia': ['Suecia', 'Finés', 'nordicos'],
  'Malta': ['Italia', 'Maltés', 'europa_sur'], 'Chipre': ['Grecia', 'Griego', 'europa_sur']
};
const GENERICO = { tier: 'RARO', region: 'europa_este', talento: 0.3, idiomas: ['Inglés'], pool: 'europa_este', cuotaExtranjeros: 1, escuela: 1, alturaOffset: 0, economia: 0.5 };
/** Config de cualquier país: listado > subnacional > federación del club > genérico (nunca rompe con países desconocidos). */
function infoPais(nombre, federacion) {
  const n = normalizarPais(nombre);
  if (PAISES[n]) return PAISES[n];
  if (SUBNACIONAL[n]) { const [base, idioma, region] = SUBNACIONAL[n]; return { ...(PAISES[base] || GENERICO), idiomas: [idioma], region, tier: 'RARO', talento: 0.3, economia: 0.5 }; }
  const f = federacion && PAISES[normalizarPais(federacion)];
  if (f) return { ...f, tier: 'RARO', talento: 0.4, economia: 0.5 };
  return GENERICO;
}

// Si tus ficheros de bandera no se llaman "<País>.png", añade excepciones aquí.
const BANDERA_ARCHIVO = {};
const archivoBandera = (nac) => BANDERA_ARCHIVO[nac] || `${nac}.png`;

// Afinidades históricas/migratorias: AFINIDAD[paisClub][paisOrigen] = multiplicador de peso (por defecto 1).
const SUD_VECINOS = ['Argentina', 'Uruguay', 'Colombia', 'Paraguay', 'Chile', 'Venezuela', 'Perú', 'Ecuador', 'Bolivia', 'Brasil'];
const vecinos = (m, excl) => Object.fromEntries(SUD_VECINOS.filter((p) => p !== excl).map((p) => [p, m]));
const AFINIDAD = {
  'España': { Argentina: 2.5, Colombia: 2.5, Uruguay: 2.5, Francia: 1.2, Marruecos: 1.8, Portugal: 1.8, Brasil: 1.6, Ecuador: 2, Chile: 2, Venezuela: 2, México: 1.5 },
  'Inglaterra': { Francia: 1.5, Irlanda: 4, 'Países Bajos': 1.3, Bélgica: 1.5, Nigeria: 1.8, Ghana: 2, 'Estados Unidos': 1.5, Australia: 2.5, Noruega: 1.5, Dinamarca: 1.4, Suecia: 1.4 },
  'Italia': { Argentina: 1.8, Brasil: 1.4, Croacia: 1.8, Serbia: 1.8, Francia: 1.2, Senegal: 1.5, Suiza: 1.8, Eslovenia: 2 },
  'Alemania': { Austria: 3, Suiza: 2.5, Turquía: 3, Polonia: 2, Francia: 1.2, 'Países Bajos': 1.5, Croacia: 1.5, Serbia: 1.5, Dinamarca: 1.4, 'República Checa': 2 },
  'Francia': { Senegal: 3, 'Costa de Marfil': 3, Camerún: 3, Argelia: 3, Marruecos: 3, Bélgica: 2, Portugal: 1.5, Brasil: 1.3, Ghana: 1.5 },
  'Portugal': { Brasil: 6, Argentina: 1.5, Uruguay: 1.5, España: 1.5 },
  'Países Bajos': { Bélgica: 3, Marruecos: 2.5, Turquía: 1.8, Dinamarca: 1.5 },
  'Brasil': { ...vecinos(40, 'Brasil'), Portugal: 4 },
  'Argentina': { ...vecinos(40, 'Argentina'), España: 2 }
};

module.exports = { PAISES, AFINIDAD, normalizarPais, archivoBandera, infoPais };
