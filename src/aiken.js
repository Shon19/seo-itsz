// Importador de preguntas en formato AIKEN (el mismo que usa Moodle).
//
//   ¿Texto de la pregunta?
//   A. Primera opción
//   B. Segunda opción
//   C. Tercera opción
//   ANSWER: B
//
// Extensiones opcionales (después de ANSWER, una por línea):
//   TIEMPO: 45            segundos para responder
//   PUNTOS: 2             valor de la pregunta (solo en modo de puntaje personalizado)
//   RETRO: explicación    retroalimentación que verá el alumno
// Se aceptan "A." o "A)", "ANSWER:" o "RESPUESTA:", varias correctas "ANSWER: A, C",
// y si las opciones son exactamente Verdadero / Falso se crea un reactivo de tipo Verdadero/Falso.
// En encuestas la línea ANSWER es opcional (no hay respuesta correcta).

const RE_OPCION = /^([A-Za-z])\s*[.)]\s*(\S.*)$/;
const RE_RESPUESTA = /^(?:ANSWER|RESPUESTA)\s*:\s*(.*)$/i;
const RE_EXTRA = /^(TIEMPO|PUNTOS|PUNTAJE|RETRO|RETROALIMENTACION|RETROALIMENTACIÓN|FEEDBACK)\s*:\s*(.*)$/i;

function normalizar(texto) {
  return String(texto || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(/\t/g, ' ');
}

/**
 * Convierte texto AIKEN en preguntas listas para guardarse.
 * @param {string} texto
 * @param {{encuesta?: boolean, tiempo?: number}} opciones
 * @returns {{preguntas: object[], errores: {bloque:number, linea:number, mensaje:string, texto:string}[]}}
 */
function parsearAiken(texto, { encuesta = false, tiempo = 30 } = {}) {
  const lineas = normalizar(texto).split('\n');
  const preguntas = [];
  const errores = [];
  let actual = null;
  let numBloque = 0;

  const nuevo = (linea, n) => ({ texto: [linea], opciones: [], respuesta: null, extras: {}, linea: n, bloque: ++numBloque, cerrada: false });

  function cerrar() {
    if (!actual) return;
    const b = actual;
    actual = null;
    const err = msg => errores.push({ bloque: b.bloque, linea: b.linea, mensaje: msg, texto: b.texto.join(' ').slice(0, 90) });
    const enunciado = b.texto.join('\n').trim();
    if (!enunciado) return err('Falta el texto de la pregunta');
    if (b.opciones.length < 2) return err('Se necesitan al menos 2 opciones (A. … B. …)');
    const letras = b.opciones.map(o => o.letra);
    if (new Set(letras).size !== letras.length) return err('Hay letras de opción repetidas');
    let correctas = [];
    if (b.respuesta != null) {
      // Acepta "B", "A, C", "A y C" e incluso "B. El router" (toma solo las letras sueltas).
      correctas = b.respuesta.toUpperCase().split(/[\s,;]+/).filter(t => /^[A-Z][.)]?$/.test(t) && t !== 'Y').map(t => t[0]);
      const malas = correctas.filter(l => !letras.includes(l));
      if (!correctas.length) return err('La línea ANSWER está vacía');
      if (malas.length) return err(`ANSWER: ${malas.join(', ')} no corresponde a ninguna opción`);
    } else if (!encuesta) {
      return err('Falta la línea ANSWER: (respuesta correcta)');
    }
    const textos = b.opciones.map(o => o.texto.trim());
    const esVF = textos.length === 2 && /^verdadero$/i.test(textos[0]) && /^falso$/i.test(textos[1]);
    const p = {
      tipo_pregunta: esVF && !encuesta ? 'verdadero_falso' : 'opcion_multiple',
      texto_pregunta: enunciado,
      tiempo_limite_segundos: tiempo,
      puntaje_asignado: 1,
      retroalimentacion: '',
      opciones: b.opciones.map(o => ({ texto_opcion: o.texto.trim(), es_correcta: encuesta ? 0 : (correctas.includes(o.letra) ? 1 : 0) })),
    };
    if (esVF && !encuesta && correctas.length !== 1) return err('En Verdadero/Falso solo puede haber una respuesta');
    const ex = b.extras;
    if (ex.tiempo != null) {
      const t = parseInt(ex.tiempo, 10);
      if (!(t >= 5 && t <= 600)) return err('TIEMPO debe estar entre 5 y 600 segundos');
      p.tiempo_limite_segundos = t;
    }
    if (ex.puntos != null) {
      const v = parseFloat(String(ex.puntos).replace(',', '.'));
      if (!(v > 0 && v <= 1000)) return err('PUNTOS debe ser un número mayor que 0');
      p.puntaje_asignado = v;
    }
    if (ex.retro) p.retroalimentacion = ex.retro;
    p.bloque = b.bloque;
    preguntas.push(p);
  }

  lineas.forEach((crudo, i) => {
    const n = i + 1;
    const linea = crudo.trim();
    if (!linea) {
      // Línea en blanco: separa preguntas cuando la actual ya tiene opciones o su respuesta.
      if (actual && (actual.cerrada || actual.opciones.length >= 2)) cerrar();
      return;
    }
    let m;
    if (actual && (m = linea.match(RE_RESPUESTA))) {
      actual.respuesta = m[1].trim();
      actual.cerrada = true;
      return;
    }
    if (actual && (m = linea.match(RE_EXTRA))) {
      const k = m[1].toLowerCase();
      const clave = k.startsWith('tiempo') ? 'tiempo' : k.startsWith('punt') ? 'puntos' : 'retro';
      actual.extras[clave] = m[2].trim();
      return;
    }
    if (actual && actual.cerrada) {
      // Empieza otra pregunta aunque no haya línea en blanco.
      cerrar();
    }
    if (actual && (m = linea.match(RE_OPCION)) && (actual.opciones.length || m[1].toUpperCase() === 'A')) {
      actual.opciones.push({ letra: m[1].toUpperCase(), texto: m[2] });
      return;
    }
    if (!actual) { actual = nuevo(linea, n); return; }
    if (actual.opciones.length) {
      // Texto suelto después de las opciones: continúa la última opción.
      actual.opciones[actual.opciones.length - 1].texto += ' ' + linea;
    } else {
      actual.texto.push(linea);
    }
  });
  cerrar();
  return { preguntas, errores };
}

// Instrucciones/prompt para generar preguntas con una IA (ChatGPT, Gemini, Claude…).
function promptAiken({ tema = '[TEMA]', cantidad = 10, encuesta = false } = {}) {
  if (encuesta) {
    return `Genera ${cantidad} preguntas de encuesta sobre "${tema}" en formato AIKEN.
Reglas obligatorias:
1. Escribe la pregunta en una sola línea.
2. Debajo, de 2 a 6 opciones, cada una en su propia línea, empezando con letra mayúscula y punto: "A. ", "B. ", "C. "…
3. NO escribas línea ANSWER (es una encuesta, no hay respuesta correcta).
4. Deja UNA línea en blanco entre pregunta y pregunta.
5. No uses numeración, viñetas, negritas, Markdown ni texto adicional antes o después.

Ejemplo:
¿Qué tan claro fue el tema de hoy?
A. Muy claro
B. Claro
C. Poco claro
D. Nada claro

¿Qué formato prefieres para la siguiente clase?
A. Exposición
B. Práctica en laboratorio
C. Trabajo en equipo`;
  }
  return `Genera ${cantidad} preguntas de opción múltiple sobre "${tema}" en formato AIKEN.
Reglas obligatorias:
1. Escribe la pregunta en una sola línea.
2. Debajo, de 2 a 6 opciones, cada una en su propia línea, empezando con letra mayúscula y punto: "A. ", "B. ", "C. "…
3. Después de las opciones escribe la respuesta correcta así: "ANSWER: B" (solo la letra, en mayúscula).
4. Opcional, después de ANSWER: "RETRO: explicación breve de por qué es correcta" y "TIEMPO: 30" (segundos).
5. Para preguntas de verdadero o falso usa exactamente "A. Verdadero" y "B. Falso".
6. Deja UNA línea en blanco entre pregunta y pregunta.
7. No uses numeración, viñetas, negritas, Markdown ni texto adicional antes o después.

Ejemplo:
¿Qué dispositivo asigna direcciones IP en una red local?
A. El switch
B. El router con DHCP
C. El cable de red
D. La tarjeta de video
ANSWER: B
RETRO: El servicio DHCP del router entrega las direcciones IP.
TIEMPO: 30

El protocolo HTTP cifra la información por sí mismo.
A. Verdadero
B. Falso
ANSWER: B`;
}

module.exports = { parsearAiken, promptAiken };
