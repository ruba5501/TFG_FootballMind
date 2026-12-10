'use strict';
/**
 * Definición declarativa de cada rol de staff. Para añadir un rol nuevo solo hay que añadir una entrada aquí
 * (y su `tipo` al enum del schema).
 *
 *  atributos:  { nombre: pesoEnLaCalidadDelRol }   (0-100). La "calidad" del rol es la media ponderada.
 *  efectos:    qué hace cada atributo en el juego (documentación + contrato para tu motor).
 *  perfiles:   especializaciones. fuertes (+) / debiles (-) deshacen la "planitud" (nadie es bueno en todo).
 *  edad:       [media, sd, min, max].  prestigio: desplazamiento de reputación personal frente al club.
 *  licencia:   true si el rol exige titulación de entrenador.
 *  salario:    w0 (€/año a calidad 60), k (crecimiento exponencial), min.
 *  cantidad:   (rep, esUsuario) => nº de empleados de este rol en el club.
 */
const G = { id: 'GENERALISTA', nombre: 'Generalista', peso: 3, fuertes: [], debiles: [] };
const perfil = (id, nombre, peso, fuertes, debiles = []) => ({ id, nombre, peso, fuertes, debiles });
const extra = (rep, umbral) => (rep > umbral ? 1 : 0);

const ROLES = {
  entrenadorPrincipal: {
    etiqueta: 'Entrenador principal', licencia: true, edad: [50, 7, 34, 72], prestigio: 2,
    atributos: { tactica: 1.4, gestionVestuario: 1.2, motivacion: 1, desarrolloJovenes: 0.6, lecturaPartido: 1.2, disciplina: 0.6, adaptabilidadTactica: 0.8 },
    efectos: {
      tactica: 'Multiplica el rendimiento de estilo/formación elegidos', gestionVestuario: 'Cohesión, conflictos y moral del grupo',
      motivacion: 'Bonus de moral/rendimiento en partidos clave', desarrolloJovenes: 'Progresión de jugadores ≤23 con minutos',
      lecturaPartido: 'Calidad de cambios y ajustes durante el partido', disciplina: 'Reduce tarjetas/conflictos; penaliza a los díscolos',
      adaptabilidadTactica: 'Cuánto se resiente al jugar fuera de su estilo preferido'
    },
    perfiles: [G,
      perfil('ESTRATEGA', 'Estratega', 2, ['tactica', 'lecturaPartido'], ['motivacion']),
      perfil('MOTIVADOR', 'Motivador', 2, ['motivacion', 'gestionVestuario'], ['tactica']),
      perfil('FORMADOR', 'Formador', 1.5, ['desarrolloJovenes', 'gestionVestuario'], ['lecturaPartido']),
      perfil('DISCIPLINARIO', 'Disciplinario', 1.5, ['disciplina', 'gestionVestuario'], ['adaptabilidadTactica']),
      perfil('PRAGMATICO', 'Pragmático', 1.5, ['lecturaPartido', 'adaptabilidadTactica'], ['desarrolloJovenes'])],
    salario: { w0: 450_000, k: 0.085, min: 40_000 },
    cantidad: (rep, usuario) => (usuario ? 0 : 1)
  },
  segundoEntrenador: {
    etiqueta: 'Segundo entrenador', licencia: true, edad: [46, 7, 32, 66], prestigio: -2,
    atributos: { apoyoTactico: 1.2, balonParado: 1, analisisRival: 1, gestionVestuario: 0.8, motivacion: 0.6 },
    efectos: {
      apoyoTactico: 'Compensa parte de la debilidad táctica del principal y lo sustituye en su ausencia', balonParado: 'Eficacia de córners/faltas',
      analisisRival: 'Bonus de preparación contra el rival', gestionVestuario: 'Apoyo a la cohesión', motivacion: 'Apoyo a la moral'
    },
    perfiles: [G, perfil('ESPECIALISTA_ABP', 'Especialista en ABP', 2, ['balonParado'], ['motivacion']),
      perfil('ANALISTA', 'Analista', 2, ['analisisRival', 'apoyoTactico'], ['gestionVestuario']),
      perfil('LIDER_VESTUARIO', 'Hombre de vestuario', 2, ['gestionVestuario', 'motivacion'], ['analisisRival'])],
    salario: { w0: 110_000, k: 0.07, min: 25_000 }, cantidad: () => 1
  },
  preparadorFisico: {
    etiqueta: 'Preparador físico', licencia: false, edad: [42, 7, 28, 62], prestigio: -3,
    atributos: { cargaEntrenamiento: 1.2, periodizacion: 1, prevencionLesiones: 1.2, nutricion: 0.5 },
    efectos: {
      cargaEntrenamiento: 'Ganancia de forma/atributos físicos con el entrenamiento', periodizacion: 'Ritmo de acumulación de fatiga',
      prevencionLesiones: 'Multiplica la probabilidad de lesión muscular', nutricion: 'Recuperación y condición física base'
    },
    perfiles: [G, perfil('CARGA', 'Especialista en carga', 2, ['cargaEntrenamiento'], ['nutricion']),
      perfil('PREVENCION', 'Preventivo', 2, ['prevencionLesiones', 'periodizacion'], ['cargaEntrenamiento'])],
    salario: { w0: 90_000, k: 0.07, min: 20_000 }, cantidad: (rep) => 1 + extra(rep, 75)
  },
  preparadorTecnico: {
    etiqueta: 'Preparador técnico', licencia: true, edad: [42, 7, 28, 62], prestigio: -4,
    atributos: { tecnicaIndividual: 1.3, pedagogia: 1, balonParado: 0.5 },
    efectos: { tecnicaIndividual: 'Mejora de atributos técnicos (pase, control, regate)', pedagogia: 'Eficiencia de la enseñanza', balonParado: 'Entrenamiento de lanzadores' },
    perfiles: [G, perfil('MAESTRO', 'Maestro de la técnica', 2, ['tecnicaIndividual'], ['balonParado'])],
    salario: { w0: 70_000, k: 0.07, min: 20_000 }, cantidad: (rep) => 1 + extra(rep, 75)
  },
  preparadorTactico: {
    etiqueta: 'Preparador táctico', licencia: true, edad: [42, 7, 28, 62], prestigio: -4,
    atributos: { planificacionTactica: 1.3, videoAnalisis: 1, pedagogia: 0.8 },
    efectos: { planificacionTactica: 'Velocidad de asimilación del estilo por parte de la plantilla', videoAnalisis: 'Calidad de informes de rivales', pedagogia: 'Eficiencia de la enseñanza táctica' },
    perfiles: [G, perfil('ANALITICO', 'Analítico', 2, ['videoAnalisis'], ['pedagogia'])],
    salario: { w0: 70_000, k: 0.07, min: 20_000 }, cantidad: () => 1
  },
  preparadorPorteros: {
    etiqueta: 'Entrenador de porteros', licencia: true, edad: [45, 8, 30, 66], prestigio: -5,
    atributos: { tecnicaPorteros: 1.3, desarrolloPorteros: 1, pedagogia: 0.6 },
    efectos: { tecnicaPorteros: 'Progresión de atributos de portero', desarrolloPorteros: 'Desarrollo de porteros jóvenes', pedagogia: 'Eficiencia de la enseñanza' },
    perfiles: [G, perfil('FORMADOR_PORTEROS', 'Formador de porteros', 2, ['desarrolloPorteros'], ['tecnicaPorteros'])],
    salario: { w0: 65_000, k: 0.07, min: 20_000 }, cantidad: () => 1
  },
  psicologo: {
    etiqueta: 'Psicólogo', licencia: false, edad: [46, 8, 30, 68], prestigio: -5,
    atributos: { gestionMoral: 1.2, resolucionConflictos: 1.1, manejoPresion: 1 },
    efectos: { gestionMoral: 'Recuperación de moral tras malos resultados', resolucionConflictos: 'Reduce la duración de conflictos de vestuario', manejoPresion: 'Rendimiento de la plantilla en partidos de máxima presión' },
    perfiles: [G, perfil('MEDIADOR', 'Mediador', 2, ['resolucionConflictos'], ['manejoPresion']), perfil('COACH_MENTAL', 'Coach mental', 2, ['manejoPresion', 'gestionMoral'], ['resolucionConflictos'])],
    salario: { w0: 70_000, k: 0.065, min: 20_000 }, cantidad: () => 1
  },
  medico: {
    etiqueta: 'Médico', licencia: false, edad: [50, 8, 32, 70], prestigio: -3,
    atributos: { diagnostico: 1.1, rehabilitacion: 1.2, prevencionLesiones: 1 },
    efectos: { diagnostico: 'Precisión del parte médico (error en duración/gravedad estimada)', rehabilitacion: 'Reduce la duración real de las lesiones y las recaídas', prevencionLesiones: 'Complementa al preparador físico' },
    perfiles: [G, perfil('DIAGNOSTICADOR', 'Diagnosticador', 2, ['diagnostico'], ['rehabilitacion']), perfil('REHABILITADOR', 'Rehabilitador', 2, ['rehabilitacion'], ['diagnostico'])],
    salario: { w0: 90_000, k: 0.07, min: 25_000 }, cantidad: () => 1
  },
  fisio: {
    etiqueta: 'Fisioterapeuta', licencia: false, edad: [41, 7, 26, 62], prestigio: -6,
    atributos: { recuperacion: 1.2, gestionFatiga: 1, prevencionLesiones: 0.8 },
    efectos: { recuperacion: 'Recuperación de fatiga entre partidos', gestionFatiga: 'Detecta jugadores al límite antes de lesionarse', prevencionLesiones: 'Complementa prevención' },
    perfiles: [G],
    salario: { w0: 55_000, k: 0.065, min: 18_000 }, cantidad: (rep) => 1 + extra(rep, 75)
  },
  ojeador: {
    etiqueta: 'Ojeador', licencia: false, edad: [48, 9, 28, 70], prestigio: -5,
    atributos: { precision: 1.3, deteccion: 1, intuicionTalento: 1.1, conocimientoRegional: 1 },
    efectos: { precision: 'Reduce el error de estimación de CA en sus informes', deteccion: 'Nº/velocidad de jugadores relevantes que encuentra', intuicionTalento: 'Reduce el error al estimar el POTENCIAL (PA)', conocimientoRegional: 'Bonus de precisión en su región/países conocidos' },
    perfiles: [G, perfil('CAZATALENTOS', 'Cazatalentos', 2, ['intuicionTalento', 'deteccion'], ['precision']), perfil('EVALUADOR', 'Evaluador riguroso', 2, ['precision'], ['deteccion'])],
    salario: { w0: 60_000, k: 0.07, min: 18_000 }, cantidad: (rep) => (rep > 70 ? 3 : rep > 40 ? 2 : 1)
  },
  jefeOjeadores: {
    etiqueta: 'Jefe de ojeadores', licencia: false, edad: [52, 7, 36, 70], prestigio: 0,
    atributos: { precisionInformes: 1.3, redContactos: 1, coordinacion: 1, intuicionTalento: 1.1, conocimientoGlobal: 0.8 },
    efectos: { precisionInformes: 'Bonus de precisión a TODOS los informes del club', redContactos: 'Acceso a jugadores fuera del radar (tapados)', coordinacion: 'Nº de misiones simultáneas efectivas', intuicionTalento: 'Reduce el error de PA global', conocimientoGlobal: 'Penaliza menos los países sin ojeador' },
    perfiles: [G, perfil('REDES', 'Hombre de contactos', 2, ['redContactos'], ['precisionInformes']), perfil('METODICO', 'Metódico', 2, ['precisionInformes', 'coordinacion'], ['redContactos'])],
    salario: { w0: 120_000, k: 0.075, min: 30_000 }, cantidad: (rep) => (rep >= 55 ? 1 : 0)
  },
  ojeadorCantera: {
    etiqueta: 'Ojeador de cantera', licencia: false, edad: [46, 9, 28, 68], prestigio: -6,
    atributos: { precision: 1, deteccion: 1.2, intuicionTalento: 1.3, conocimientoRegional: 1 },
    efectos: { precision: 'Precisión de informes de juveniles', deteccion: 'Descubrimiento de promesas', intuicionTalento: 'Estimación del potencial de juveniles', conocimientoRegional: 'Bonus en su región' },
    perfiles: [G], salario: { w0: 45_000, k: 0.07, min: 18_000 }, cantidad: () => 1
  },
  entrenadorCantera: {
    etiqueta: 'Entrenador de cantera', licencia: true, edad: [42, 8, 28, 62], prestigio: -5,
    atributos: { desarrolloJovenes: 1.4, pedagogia: 1.1, tecnicaIndividual: 0.8, disciplina: 0.6 },
    efectos: { desarrolloJovenes: 'Velocidad de progresión del filial/cantera', pedagogia: 'Eficiencia de enseñanza', tecnicaIndividual: 'Mejora técnica', disciplina: 'Reduce problemas de conducta juveniles' },
    perfiles: [G, perfil('FORMADOR', 'Formador', 2, ['desarrolloJovenes'], ['disciplina'])],
    salario: { w0: 60_000, k: 0.07, min: 18_000 }, cantidad: () => 1
  },
  directorDeportivo: {
    etiqueta: 'Director deportivo', licencia: false, edad: [51, 7, 36, 68], prestigio: 0,
    atributos: { negociacion: 1.3, valoracionMercado: 1.2, redAgentes: 1, planificacionPlantilla: 1 },
    efectos: { negociacion: 'Mejora el precio final de fichajes/ventas y la aceptación de ofertas', valoracionMercado: 'Error al valorar jugadores; evita pagar de más', redAgentes: 'Reduce comisiones y abre acceso a agentes libres', planificacionPlantilla: 'Calidad de sus recomendaciones de plantilla' },
    perfiles: [G, perfil('NEGOCIADOR', 'Negociador duro', 2, ['negociacion'], ['planificacionPlantilla']), perfil('PLANIFICADOR', 'Planificador', 2, ['planificacionPlantilla', 'valoracionMercado'], ['redAgentes'])],
    salario: { w0: 300_000, k: 0.08, min: 40_000 }, cantidad: () => 1
  },
  directorFinanciero: {
    etiqueta: 'Director financiero', licencia: false, edad: [48, 7, 34, 66], prestigio: -2,
    atributos: { gestionPresupuesto: 1.2, negociacionComercial: 1.1, eficienciaSalarial: 1.1, visionEconomica: 0.8 },
    efectos: { gestionPresupuesto: 'Holgura real del presupuesto y menor riesgo de déficit', negociacionComercial: 'Ingresos por patrocinio y derechos comerciales', eficienciaSalarial: 'Descuento en renovaciones y bonos', visionEconomica: 'Precisión de las proyecciones financieras' },
    perfiles: [G, perfil('COMERCIAL', 'Comercial', 2, ['negociacionComercial'], ['eficienciaSalarial']), perfil('AUSTERO', 'Austero', 2, ['eficienciaSalarial', 'gestionPresupuesto'], ['negociacionComercial'])],
    salario: { w0: 220_000, k: 0.075, min: 35_000 }, cantidad: (rep) => (rep >= 45 ? 1 : 0)
  }
};
module.exports = ROLES;
