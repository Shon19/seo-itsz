// Aleatorización reproducible: cada alumno recibe un orden distinto de preguntas y opciones,
// pero el mismo alumno obtiene siempre el mismo orden (si recarga o se reconecta).

// Generador pseudoaleatorio mulberry32 a partir de una semilla entera.
function generador(semilla) {
  let a = semilla >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fisher–Yates: no modifica el arreglo original.
function barajar(arr, semilla) {
  const r = generador(semilla);
  const copia = arr.slice();
  for (let i = copia.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [copia[i], copia[j]] = [copia[j], copia[i]];
  }
  return copia;
}

// Semilla derivada del participante y de un elemento (p. ej. la pregunta) para que
// cada lista se baraje de manera independiente.
function semillaDe(...partes) {
  let h = 2166136261;
  for (const c of partes.join('|')) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

module.exports = { generador, barajar, semillaDe };
