// Motor de calificación automática (funciones puras, verificadas con pruebas de caja blanca).
//
// Formato de respuesta que envía el alumno según el tipo de pregunta:
//   opcion_multiple / verdadero_falso : { id_opcion: 12 }
//   relacion                          : { pares: { "21": "Asignar direcciones IP", ... } }  (id_opcion -> texto pareja)
//   ordenamiento                      : { orden: [31, 33, 32, 34] }                          (ids en el orden elegido)

const TOLERANCIA_MS = 2000; // margen por latencia de red antes de considerar una respuesta fuera de tiempo

function redondear(n, dec = 2) {
  const f = 10 ** dec;
  return Math.round((n + Number.EPSILON) * f) / f;
}

// Devuelve la fracción de crédito (0..1) obtenida en la pregunta, sin considerar tiempo.
function fraccionCredito(pregunta, opciones, respuesta) {
  if (!respuesta || typeof respuesta !== 'object') return 0;
  switch (pregunta.tipo_pregunta) {
    case 'opcion_multiple':
    case 'verdadero_falso': {
      const op = opciones.find(o => o.id_opcion === Number(respuesta.id_opcion));
      return op && op.es_correcta ? 1 : 0;
    }
    case 'relacion': {
      const pares = respuesta.pares || {};
      if (!opciones.length) return 0;
      const bien = opciones.filter(o => String(pares[o.id_opcion] ?? '').trim() === String(o.pareja ?? '').trim()).length;
      return bien / opciones.length;
    }
    case 'ordenamiento': {
      const orden = Array.isArray(respuesta.orden) ? respuesta.orden.map(Number) : [];
      if (!opciones.length || orden.length !== opciones.length) return 0;
      if (new Set(orden).size !== orden.length) return 0; // ids repetidos = respuesta inválida
      const bien = orden.filter((id, i) => {
        const op = opciones.find(o => o.id_opcion === id);
        return op && op.orden_correcto === i + 1;
      }).length;
      return bien / opciones.length;
    }
    default:
      return 0;
  }
}

// Factor de velocidad para el modo contrarreloj: 1.0 si responde al instante, 0.5 al límite.
function factorVelocidad(tiempoMs, limiteSeg) {
  const limiteMs = Math.max(1, limiteSeg * 1000);
  const r = Math.min(1, Math.max(0, tiempoMs / limiteMs));
  return 0.5 + 0.5 * (1 - r);
}

// Evalúa una respuesta individual.
function evaluarRespuesta(pregunta, opciones, respuesta, tiempoMs, contrarreloj = false) {
  const limiteMs = pregunta.tiempo_limite_segundos * 1000;
  const fueraDeTiempo = tiempoMs > limiteMs + TOLERANCIA_MS;
  const fraccion = fueraDeTiempo ? 0 : fraccionCredito(pregunta, opciones, respuesta);
  const base = pregunta.puntaje_asignado * fraccion;
  const puntaje = contrarreloj && fraccion > 0
    ? base * factorVelocidad(Math.min(tiempoMs, limiteMs), pregunta.tiempo_limite_segundos)
    : base;
  return {
    correcta: fraccion === 1,
    fraccion: redondear(fraccion, 4),
    puntaje_base: redondear(base),
    puntaje: redondear(puntaje),
    fuera_de_tiempo: fueraDeTiempo,
  };
}

// Construye la solución correcta para mostrarla como retroalimentación inmediata.
function solucion(pregunta, opciones) {
  switch (pregunta.tipo_pregunta) {
    case 'opcion_multiple':
    case 'verdadero_falso':
      return { correctas: opciones.filter(o => o.es_correcta).map(o => o.texto_opcion) };
    case 'relacion':
      return { pares: opciones.map(o => [o.texto_opcion, o.pareja]) };
    case 'ordenamiento':
      return { orden: [...opciones].sort((a, b) => a.orden_correcto - b.orden_correcto).map(o => o.texto_opcion) };
    default:
      return {};
  }
}

// Resumen final de un participante.
// detalles: [{ es_correcta, puntaje, puntaje_base, tiempo_utilizado }]; preguntas: [{ puntaje_asignado }]
// escala: 10 o 100. La calificación siempre se normaliza: escala × (puntos base obtenidos ÷ puntos posibles),
// así que no importa si los puntos personalizados suman más o menos que la escala.
function resumenFinal(detalles, preguntas, escala = 10) {
  const total = preguntas.reduce((s, p) => s + p.puntaje_asignado, 0);
  const aciertos = detalles.filter(d => d.es_correcta).length;
  const errores = preguntas.length - aciertos; // no contestadas cuentan como error
  const puntuacion = detalles.reduce((s, d) => s + d.puntaje, 0);
  const base = detalles.reduce((s, d) => s + (d.puntaje_base ?? d.puntaje), 0);
  const calificacion = total > 0 ? (escala * base) / total : 0;
  return {
    numero_aciertos: aciertos,
    numero_errores: errores,
    puntuacion_obtenida: redondear(puntuacion),
    calificacion_final: redondear(Math.min(escala, calificacion), 1),
    tiempo_total: detalles.reduce((s, d) => s + (d.tiempo_utilizado || 0), 0),
  };
}

// Puntaje efectivo de cada pregunta según el modo de la evaluación.
//   equitativo   : cada pregunta vale escala / N (el docente no captura puntos)
//   personalizado: cada pregunta vale lo que el docente escribió
function aplicarPesos(preguntas, { escala = 10, modo_puntaje = 'personalizado' } = {}) {
  const n = preguntas.length;
  return preguntas.map(p => ({
    ...p,
    puntaje_personalizado: p.puntaje_asignado,
    puntaje_asignado: modo_puntaje === 'equitativo' && n > 0 ? escala / n : p.puntaje_asignado,
  }));
}

module.exports = { aplicarPesos, evaluarRespuesta, fraccionCredito, factorVelocidad, resumenFinal, solucion, redondear, TOLERANCIA_MS };
