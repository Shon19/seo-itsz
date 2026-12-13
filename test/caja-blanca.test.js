// Pruebas de caja blanca: lógica de calificación y algoritmos de aleatorización.
// Ejecutar con:  npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluarRespuesta, fraccionCredito, factorVelocidad, resumenFinal, solucion, aplicarPesos, TOLERANCIA_MS } = require('../src/calificacion');
const { barajar, generador, semillaDe } = require('../src/aleatorio');
const { abrir } = require('../src/db');
const { crearServicio } = require('../src/servicio');

// ---------- Datos de prueba ----------
const pOM = { tipo_pregunta: 'opcion_multiple', tiempo_limite_segundos: 30, puntaje_asignado: 2 };
const oOM = [{ id_opcion: 1, es_correcta: 0 }, { id_opcion: 2, es_correcta: 1 }, { id_opcion: 3, es_correcta: 0 }];
const pVF = { tipo_pregunta: 'verdadero_falso', tiempo_limite_segundos: 20, puntaje_asignado: 1 };
const oVF = [{ id_opcion: 10, texto_opcion: 'Verdadero', es_correcta: 0 }, { id_opcion: 11, texto_opcion: 'Falso', es_correcta: 1 }];
const pREL = { tipo_pregunta: 'relacion', tiempo_limite_segundos: 60, puntaje_asignado: 3 };
const oREL = [{ id_opcion: 20, texto_opcion: 'HTTP', pareja: 'Web' }, { id_opcion: 21, texto_opcion: 'DHCP', pareja: 'IP' }, { id_opcion: 22, texto_opcion: 'WS', pareja: 'Tiempo real' }];
const pORD = { tipo_pregunta: 'ordenamiento', tiempo_limite_segundos: 60, puntaje_asignado: 4 };
const oORD = [{ id_opcion: 30, texto_opcion: 'A', orden_correcto: 1 }, { id_opcion: 31, texto_opcion: 'B', orden_correcto: 2 }, { id_opcion: 32, texto_opcion: 'C', orden_correcto: 3 }, { id_opcion: 33, texto_opcion: 'D', orden_correcto: 4 }];

// ---------- Opción múltiple / Verdadero-Falso ----------
test('CB-01 opción múltiple: respuesta correcta otorga el puntaje completo', () => {
  const r = evaluarRespuesta(pOM, oOM, { id_opcion: 2 }, 5000);
  assert.equal(r.correcta, true); assert.equal(r.puntaje, 2);
});
test('CB-02 opción múltiple: respuesta incorrecta otorga 0', () => {
  const r = evaluarRespuesta(pOM, oOM, { id_opcion: 1 }, 5000);
  assert.equal(r.correcta, false); assert.equal(r.puntaje, 0);
});
test('CB-03 opción múltiple: id inexistente, nulo o texto no rompe el motor', () => {
  assert.equal(fraccionCredito(pOM, oOM, { id_opcion: 999 }), 0);
  assert.equal(fraccionCredito(pOM, oOM, null), 0);
  assert.equal(fraccionCredito(pOM, oOM, 'hola'), 0);
  assert.equal(fraccionCredito(pOM, oOM, { id_opcion: '2' }), 1, 'acepta el id como texto');
});
test('CB-04 verdadero/falso: evalúa correctamente ambas ramas', () => {
  assert.equal(evaluarRespuesta(pVF, oVF, { id_opcion: 11 }, 1000).correcta, true);
  assert.equal(evaluarRespuesta(pVF, oVF, { id_opcion: 10 }, 1000).correcta, false);
});

// ---------- Relación ----------
test('CB-05 relación: todas las parejas correctas = acierto completo', () => {
  const r = evaluarRespuesta(pREL, oREL, { pares: { 20: 'Web', 21: 'IP', 22: 'Tiempo real' } }, 1000);
  assert.equal(r.correcta, true); assert.equal(r.puntaje, 3);
});
test('CB-06 relación: crédito parcial proporcional (2 de 3)', () => {
  const r = evaluarRespuesta(pREL, oREL, { pares: { 20: 'Web', 21: 'Tiempo real', 22: 'Tiempo real' } }, 1000);
  assert.equal(r.correcta, false); assert.equal(r.fraccion, 0.6667); assert.equal(r.puntaje, 2);
});
test('CB-07 relación: ignora espacios sobrantes y tolera parejas faltantes', () => {
  assert.equal(fraccionCredito(pREL, oREL, { pares: { 20: ' Web ', 21: 'IP' } }), 2 / 3);
  assert.equal(fraccionCredito(pREL, oREL, { pares: {} }), 0);
});

// ---------- Ordenamiento ----------
test('CB-08 ordenamiento: orden exacto = acierto completo', () => {
  const r = evaluarRespuesta(pORD, oORD, { orden: [30, 31, 32, 33] }, 1000);
  assert.equal(r.correcta, true); assert.equal(r.puntaje, 4);
});
test('CB-09 ordenamiento: crédito por posiciones correctas', () => {
  // A y D en su lugar, B y C intercambiados -> 2/4
  assert.equal(fraccionCredito(pORD, oORD, { orden: [30, 32, 31, 33] }), 0.5);
  // orden invertido -> 0/4
  assert.equal(fraccionCredito(pORD, oORD, { orden: [33, 32, 31, 30] }), 0);
});
test('CB-10 ordenamiento: rechaza longitudes distintas e ids repetidos (intento de trampa)', () => {
  assert.equal(fraccionCredito(pORD, oORD, { orden: [30, 31, 32] }), 0);
  assert.equal(fraccionCredito(pORD, oORD, { orden: [30, 30, 30, 30] }), 0);
});

// ---------- Tiempo ----------
test('CB-11 respuesta fuera de tiempo (límite + tolerancia) vale 0 aunque sea correcta', () => {
  const limite = pOM.tiempo_limite_segundos * 1000;
  assert.equal(evaluarRespuesta(pOM, oOM, { id_opcion: 2 }, limite + TOLERANCIA_MS).puntaje, 2, 'justo en la tolerancia aún cuenta');
  const r = evaluarRespuesta(pOM, oOM, { id_opcion: 2 }, limite + TOLERANCIA_MS + 1);
  assert.equal(r.fuera_de_tiempo, true); assert.equal(r.puntaje, 0); assert.equal(r.correcta, false);
});
test('CB-12 contrarreloj: factor de velocidad va de 1.0 (instantáneo) a 0.5 (al límite)', () => {
  assert.equal(factorVelocidad(0, 30), 1);
  assert.equal(factorVelocidad(15000, 30), 0.75);
  assert.equal(factorVelocidad(30000, 30), 0.5);
  assert.equal(factorVelocidad(99999, 30), 0.5, 'nunca baja de 0.5');
  const r = evaluarRespuesta(pOM, oOM, { id_opcion: 2 }, 15000, true);
  assert.equal(r.puntaje, 1.5); assert.equal(r.puntaje_base, 2);
});
test('CB-13 contrarreloj: respuesta incorrecta no recibe bono', () => {
  assert.equal(evaluarRespuesta(pOM, oOM, { id_opcion: 1 }, 100, true).puntaje, 0);
});

// ---------- Resultado final ----------
test('CB-14 resumen final: aciertos, errores, puntuación y calificación sobre 10', () => {
  const preguntas = [{ puntaje_asignado: 2 }, { puntaje_asignado: 1 }, { puntaje_asignado: 3 }, { puntaje_asignado: 4 }];
  const detalles = [
    { es_correcta: 1, puntaje: 2, tiempo_utilizado: 3000 },
    { es_correcta: 0, puntaje: 0, tiempo_utilizado: 4000 },
    { es_correcta: 0, puntaje: 1, tiempo_utilizado: 5000 }, // parcial
  ]; // la 4ª no se contestó
  const r = resumenFinal(detalles, preguntas);
  assert.equal(r.numero_aciertos, 1);
  assert.equal(r.numero_errores, 3, 'las no contestadas cuentan como error');
  assert.equal(r.puntuacion_obtenida, 3);
  assert.equal(r.calificacion_final, 3);
  assert.equal(r.tiempo_total, 12000);
});
test('CB-15 resumen final: evaluación perfecta = 10 y evaluación sin puntaje no divide entre cero', () => {
  assert.equal(resumenFinal([{ es_correcta: 1, puntaje: 5 }], [{ puntaje_asignado: 5 }]).calificacion_final, 10);
  assert.equal(resumenFinal([], []).calificacion_final, 0);
});
test('CB-16 la calificación usa el puntaje base (sin bono) en contrarreloj', () => {
  const r = resumenFinal([{ es_correcta: 1, puntaje: 1.5, puntaje_base: 2 }], [{ puntaje_asignado: 2 }]);
  assert.equal(r.puntuacion_obtenida, 1.5); assert.equal(r.calificacion_final, 10);
});
test('CB-17 solución mostrada como retroalimentación', () => {
  assert.deepEqual(solucion(pVF, oVF), { correctas: ['Falso'] });
  assert.deepEqual(solucion(pORD, [...oORD].reverse()).orden, ['A', 'B', 'C', 'D']);
  assert.equal(solucion(pREL, oREL).pares.length, 3);
});

// ---------- Aleatorización ----------
test('CB-18 barajar conserva todos los elementos y no modifica el original', () => {
  const orig = [1, 2, 3, 4, 5, 6, 7, 8];
  const b = barajar(orig, 1234);
  assert.deepEqual([...b].sort((x, y) => x - y), orig);
  assert.deepEqual(orig, [1, 2, 3, 4, 5, 6, 7, 8]);
});
test('CB-19 la aleatorización es reproducible con la misma semilla', () => {
  assert.deepEqual(barajar([1, 2, 3, 4, 5], 42), barajar([1, 2, 3, 4, 5], 42));
  assert.equal(semillaDe(7, 'abc'), semillaDe(7, 'abc'));
  assert.notEqual(semillaDe(7, 'abc'), semillaDe(8, 'abc'));
});
test('CB-20 alumnos distintos reciben órdenes distintos', () => {
  const ordenes = new Set();
  for (let i = 1; i <= 50; i++) ordenes.add(barajar([1, 2, 3, 4, 5, 6], semillaDe(i, 'tok' + i)).join(','));
  assert.ok(ordenes.size >= 40, `solo ${ordenes.size} órdenes distintos para 50 alumnos`);
});
test('CB-21 distribución uniforme (chi-cuadrada) del algoritmo de Fisher-Yates', () => {
  // Cuenta en qué posición cae el elemento 0 tras 60 000 barajadas de 4 elementos.
  const N = 60000, k = 4, cuenta = [0, 0, 0, 0];
  for (let s = 0; s < N; s++) cuenta[barajar([0, 1, 2, 3], semillaDe('chi', s)).indexOf(0)]++;
  const esperado = N / k;
  const chi = cuenta.reduce((a, c) => a + (c - esperado) ** 2 / esperado, 0);
  assert.ok(chi < 11.34, `chi² = ${chi.toFixed(2)} (crítico 11.34, gl=3, α=0.01)`);
});
test('CB-22 generador produce valores en [0, 1)', () => {
  const r = generador(99);
  for (let i = 0; i < 10000; i++) { const v = r(); assert.ok(v >= 0 && v < 1); }
});

// ---------- Integración con base de datos ----------
test('CB-23 flujo de servicio: ingreso, respuestas, cierre y resultados guardados', () => {
  const db = abrir(':memory:');
  const svc = crearServicio(db);
  const idSes = svc.crearSesion({ id_evaluacion: 1, nombre_sesion: 'Prueba' });
  const pin = svc.obtenerSesion(idSes).codigo_acceso;
  assert.match(pin, /^\d{6}$/);
  assert.throws(() => svc.ingresar({ pin, nombre: 'Ana' }), /matrícula/);
  const a = svc.ingresar({ pin, nombre: 'Ana', matricula: 'A1' });
  const a2 = svc.ingresar({ pin, nombre: 'Ana', matricula: 'A1' });
  assert.equal(a.id_participante, a2.id_participante, 'misma matrícula reutiliza el registro');
  assert.equal(svc.siguientePregunta(a.id_participante), null, 'en espera no se entregan preguntas');
  svc.iniciarSesion(idSes);
  let p, n = 0;
  while ((p = svc.siguientePregunta(a.id_participante))) {
    assert.equal(p.opciones?.some(o => 'es_correcta' in o) || false, false, 'no se filtran las respuestas correctas');
    svc.responder(a.id_participante, p.id_pregunta, null);
    n++;
  }
  assert.equal(n, 4);
  assert.throws(() => svc.responder(a.id_participante, p?.id_pregunta ?? 1, null), /ya fue respondida|no encontrada/);
  const r = svc.resultadoInterno(a.id_participante);
  assert.equal(r.numero_errores, 4); assert.equal(r.calificacion_final, 0); assert.equal(r.posicion, 1);
  const filas = svc.filasReporte(idSes);
  assert.equal(filas.length, 1); assert.equal(filas[0].matricula, 'A1');
  db.close();
});

// ---------- Escala y modo de puntaje ----------
const tres = [{ id_pregunta: 1, puntaje_asignado: 5 }, { id_pregunta: 2, puntaje_asignado: 3 }, { id_pregunta: 3, puntaje_asignado: 3 }];
test('CB-24 equitativo: 3 preguntas sobre 100 valen 33.33 cada una', () => {
  const ps = aplicarPesos(tres, { escala: 100, modo_puntaje: 'equitativo' });
  ps.forEach(p => assert.ok(Math.abs(p.puntaje_asignado - 100 / 3) < 1e-9));
  assert.equal(ps[0].puntaje_personalizado, 5, 'conserva el valor capturado por el docente');
});
test('CB-25 equitativo: todo correcto = 100 y 2 de 3 = 66.7', () => {
  const ps = aplicarPesos(tres, { escala: 100, modo_puntaje: 'equitativo' });
  const det = n => ps.slice(0, n).map(p => ({ es_correcta: 1, puntaje: evaluarRespuesta({ ...p, tipo_pregunta: 'opcion_multiple', tiempo_limite_segundos: 30 }, oOM, { id_opcion: 2 }, 1000).puntaje }));
  assert.equal(resumenFinal(det(3), ps, 100).calificacion_final, 100);
  assert.equal(resumenFinal(det(2), ps, 100).calificacion_final, 66.7);
});
test('CB-26 personalizado: la suma no coincide con la escala (11 de 100) y se normaliza', () => {
  const ps = aplicarPesos(tres, { escala: 100, modo_puntaje: 'personalizado' }); // 5 + 3 + 3 = 11 pts
  assert.equal(ps[0].puntaje_asignado, 5);
  const det = [{ es_correcta: 1, puntaje: 5 }, { es_correcta: 0, puntaje: 0 }, { es_correcta: 1, puntaje: 3 }]; // 8 de 11
  assert.equal(resumenFinal(det, ps, 100).calificacion_final, 72.7);   // 8/11 × 100
  assert.equal(resumenFinal(det, ps, 10).calificacion_final, 7.3);     // 8/11 × 10
});
test('CB-27 personalizado: si la suma se pasa (150 sobre 100) nunca excede la escala', () => {
  const ps = aplicarPesos([{ puntaje_asignado: 100 }, { puntaje_asignado: 50 }], { escala: 100, modo_puntaje: 'personalizado' });
  const r = resumenFinal([{ es_correcta: 1, puntaje: 100 }, { es_correcta: 1, puntaje: 50 }], ps, 100);
  assert.equal(r.calificacion_final, 100);
  assert.equal(resumenFinal([{ es_correcta: 1, puntaje: 100 }], ps, 100).calificacion_final, 66.7);
});
test('CB-28 servicio: evaluación equitativa sobre 100 de extremo a extremo', () => {
  const db = abrir(':memory:');
  const svc = crearServicio(db);
  const idEv = svc.crearEvaluacion({ titulo: 'Escala 100', escala: 100, modo_puntaje: 'equitativo' });
  for (let i = 0; i < 3; i++) svc.guardarPregunta(idEv, { tipo_pregunta: 'verdadero_falso', texto_pregunta: `P${i}`, opciones: [{ texto_opcion: 'Verdadero', es_correcta: true }, { texto_opcion: 'Falso' }] });
  assert.equal(svc.listarEvaluaciones().find(e => e.id_evaluacion === idEv).puntaje_total, 100);
  const idSes = svc.crearSesion({ id_evaluacion: idEv, aleatorizar: false });
  const a = svc.ingresar({ pin: svc.obtenerSesion(idSes).codigo_acceso, nombre: 'Ana', matricula: 'X1' });
  svc.iniciarSesion(idSes);
  let p, k = 0;
  while ((p = svc.siguientePregunta(a.id_participante))) {
    assert.equal(p.puntaje_asignado, 33.33);
    const v = svc.obtenerEvaluacion(idEv).preguntas.find(x => x.id_pregunta === p.id_pregunta).opciones.find(o => o.es_correcta).id_opcion;
    svc.responder(a.id_participante, p.id_pregunta, k++ < 2 ? { id_opcion: v } : null);
  }
  const r = svc.resultadoParticipante(a.id_participante);
  assert.equal(r.escala, 100); assert.equal(r.calificacion_final, 66.7); assert.equal(r.numero_aciertos, 2);
  // Cambiar a personalizado usa los puntos capturados (1 c/u por defecto) y sigue normalizado.
  svc.editarEvaluacion(idEv, { titulo: 'Escala 100', escala: 100, modo_puntaje: 'personalizado' });
  assert.equal(svc.obtenerEvaluacion(idEv).preguntas[0].puntaje_asignado, 1);
  db.close();
});

// ---------- v1.2: asignaturas, AIKEN, tipos de actividad, visibilidad y reportes ----------
const { parsearAiken, promptAiken } = require('../src/aiken');
const { aCSV } = require('../src/reportes');

test('CB-29 AIKEN: opción múltiple, V/F, varias correctas y extensiones', () => {
  const t = '¿Qué es HTTP?\nA. Un protocolo\nB) Un cable\nANSWER: A\nRETRO: Es un protocolo.\nTIEMPO: 45\n\n'
    + 'El cielo es verde\nA. Verdadero\nB. Falso\nANSWER: B\n\nElige pares\nA. 2\nB. 3\nC. 4\nANSWER: A, C';
  const { preguntas, errores } = parsearAiken(t);
  assert.equal(errores.length, 0);
  assert.equal(preguntas.length, 3);
  assert.equal(preguntas[0].tiempo_limite_segundos, 45);
  assert.equal(preguntas[0].retroalimentacion, 'Es un protocolo.');
  assert.equal(preguntas[1].tipo_pregunta, 'verdadero_falso');
  assert.deepEqual(preguntas[2].opciones.map(o => o.es_correcta), [1, 0, 1]);
});
test('CB-30 AIKEN: reporta errores sin perder las preguntas válidas', () => {
  const t = 'Sin respuesta\nA. a\nB. b\n\nUna sola opción\nA. a\nANSWER: A\n\nLetra inexistente\nA. a\nB. b\nANSWER: D\n\nBuena\nA. a\nB. b\nANSWER: B';
  const { preguntas, errores } = parsearAiken(t);
  assert.equal(preguntas.length, 1);
  assert.equal(preguntas[0].texto_pregunta, 'Buena');
  assert.deepEqual(errores.map(e => e.bloque), [1, 2, 3]);
  assert.match(errores[0].mensaje, /ANSWER/);
});
test('CB-31 AIKEN: en encuestas ANSWER es opcional y el prompt explica el formato', () => {
  const { preguntas, errores } = parsearAiken('¿Te gustó?\nA. Sí\nB. No\n\n¿Repetimos?\nA. Sí\nB. No', { encuesta: true });
  assert.equal(errores.length, 0); assert.equal(preguntas.length, 2);
  assert.ok(preguntas.every(p => p.opciones.every(o => o.es_correcta === 0)));
  assert.match(promptAiken({ tema: 'Redes', cantidad: 5 }), /ANSWER: B/);
  assert.doesNotMatch(promptAiken({ encuesta: true }), /^ANSWER/m);
});
test('CB-32 asignaturas e importación AIKEN en una evaluación', () => {
  const db = abrir(':memory:'); const svc = crearServicio(db);
  const idEv = svc.crearEvaluacion({ titulo: 'BD', asignatura_nueva: 'Bases de datos' });
  assert.equal(svc.crearAsignatura('bases de datos'), svc.obtenerEvaluacion(idEv).id_asignatura, 'no duplica asignaturas');
  const prev = svc.importarAiken(idEv, { texto: 'SQL es...\nA. Lenguaje\nB. Fruta\nANSWER: A\n\nMala\nA. x', vista_previa: true });
  assert.equal(prev.preguntas.length, 1); assert.equal(prev.errores.length, 1); assert.equal(svc.obtenerEvaluacion(idEv).preguntas.length, 0);
  assert.equal(svc.importarAiken(idEv, { texto: 'SQL es...\nA. Lenguaje\nB. Fruta\nANSWER: A' }).importadas, 1);
  assert.equal(svc.obtenerEvaluacion(idEv).asignatura, 'Bases de datos');
  svc.eliminarAsignatura(svc.obtenerEvaluacion(idEv).id_asignatura);
  assert.equal(svc.obtenerEvaluacion(idEv).id_asignatura, null, 'la evaluación se conserva sin asignatura');
  db.close();
});
function alumnos(svc, idSes) {
  const pin = svc.obtenerSesion(idSes).codigo_acceso;
  return [['Zapata', 'López', 'Ana', 'Z1'], ['Álvarez', 'Ruiz', 'Beto', 'A1'], ['Álvarez', 'Pérez', 'Carla', 'A2'], ['Álvarez', 'Pérez', 'Abel', 'A3']]
    .map(([apellido_paterno, apellido_materno, nombres, matricula]) => svc.ingresar({ pin, apellido_paterno, apellido_materno, nombres, matricula }));
}
test('CB-33 reporte en orden alfabético (paterno, materno, nombre) y solo con calificación', () => {
  const db = abrir(':memory:'); const svc = crearServicio(db);
  const idSes = svc.crearSesion({ id_evaluacion: 1 });
  assert.throws(() => svc.ingresar({ pin: svc.obtenerSesion(idSes).codigo_acceso, apellido_paterno: '', nombres: 'X', matricula: '9' }), /apellido paterno/);
  alumnos(svc, idSes);
  const filas = svc.filasReporte(idSes);
  assert.deepEqual(filas.map(f => f.nombres), ['Abel', 'Carla', 'Beto', 'Ana']);
  const csv = aCSV(filas, 10);
  const enc = csv.split('\r\n')[0];
  assert.match(enc, /Apellido paterno,Apellido materno,Nombre\(s\),Número de control,Calificación \(0-10\)/);
  assert.doesNotMatch(csv, /Respuestas seleccionadas|Errores|Puntuación|Aciertos/);
  db.close();
});
test('CB-34 examen: el alumno solo ve su calificación; ranking y retro según el docente', () => {
  const db = abrir(':memory:'); const svc = crearServicio(db);
  const idSes = svc.crearSesion({ id_evaluacion: 1, mostrar_retro: false });
  const [a, b] = alumnos(svc, idSes);
  svc.iniciarSesion(idSes);
  const p = svc.siguientePregunta(a.id_participante);
  const r = svc.responder(a.id_participante, p.id_pregunta, null);
  assert.equal(r.sin_retro, true); assert.equal('solucion' in r, false); assert.equal('correcta' in r, false);
  svc.finalizarSesion(idSes);
  const vista = svc.resultadoParticipante(a.id_participante);
  assert.equal(typeof vista.calificacion_final, 'number');
  assert.equal('top' in vista, false, 'no ve a los demás por omisión');
  svc.actualizarOpciones(idSes, { mostrar_ranking: true, mostrar_calificacion: false });
  const v2 = svc.resultadoParticipante(b.id_participante);
  assert.equal('calificacion_final' in v2, false);
  assert.equal(v2.top.length, 4); assert.equal(v2.top.filter(x => x.yo).length, 1);
  db.close();
});
test('CB-35 encuesta: sin calificación, resultados y conteo opcionales', () => {
  const db = abrir(':memory:'); const svc = crearServicio(db);
  const idEv = svc.crearEvaluacion({ titulo: 'Opinión', tipo_actividad: 'encuesta' });
  assert.throws(() => svc.guardarPregunta(idEv, { tipo_pregunta: 'ordenamiento', texto_pregunta: 'x', opciones: [{ texto_opcion: 'a' }, { texto_opcion: 'b' }] }), /opción múltiple/);
  svc.importarAiken(idEv, { texto: '¿Te gustó?\nA. Sí\nB. No' });
  const idSes = svc.crearSesion({ id_evaluacion: idEv, mostrar_retro: true, mostrar_calificacion: true });
  assert.equal(svc.obtenerSesion(idSes).mostrar_retro, 0); assert.equal(svc.obtenerSesion(idSes).mostrar_calificacion, 0);
  const [a, b] = alumnos(svc, idSes);
  svc.iniciarSesion(idSes);
  const p = svc.siguientePregunta(a.id_participante);
  assert.equal(p.encuesta, true);
  const si = svc.obtenerEvaluacion(idEv).preguntas[0].opciones[0].id_opcion;
  assert.equal(svc.responder(a.id_participante, p.id_pregunta, { id_opcion: si }).encuesta, true);
  svc.responder(b.id_participante, svc.siguientePregunta(b.id_participante).id_pregunta, { id_opcion: si });
  let v = svc.resultadoParticipante(a.id_participante);
  assert.equal(v.resultados_encuesta, undefined); assert.equal(v.conteo, undefined);
  svc.actualizarOpciones(idSes, { mostrar_resultados: 1, mostrar_conteo: 1 });
  v = svc.resultadoParticipante(a.id_participante);
  assert.equal(v.resultados_encuesta[0].opciones[0].n, 2); assert.equal(v.resultados_encuesta[0].opciones[0].pct, 100);
  assert.equal(v.conteo.registrados, 4);
  assert.equal(svc.filasReporte(idSes)[0].calificacion, null);
  db.close();
});
test('CB-36 cronómetro: tiempo restante exige duración y la sesión vence sola', () => {
  const db = abrir(':memory:'); const svc = crearServicio(db);
  assert.throws(() => svc.crearSesion({ id_evaluacion: 1, cronometro: 'restante' }), /duración/);
  const id = svc.crearSesion({ id_evaluacion: 1, cronometro: 'restante', duracion_min: 1 });
  svc.iniciarSesion(id);
  const rl = svc.reloj(svc.obtenerSesion(id));
  assert.equal(rl.fin_ms - rl.inicio_ms, 60000);
  assert.deepEqual(svc.sesionesVencidas(rl.inicio_ms + 59000), []);
  assert.deepEqual(svc.sesionesVencidas(rl.inicio_ms + 60000), [id]);
  svc.finalizarSesion(id);
  assert.deepEqual(svc.sesionesVencidas(rl.inicio_ms + 90000), []);
  db.close();
});

test('CB-37 grupos: una asignatura con varios grupos y sesiones por grupo', () => {
  const db = abrir(':memory:'); const svc = crearServicio(db);
  const idEv = svc.crearEvaluacion({ titulo: 'Examen U1', asignatura_nueva: 'Tecnologías emergentes' });
  svc.importarAiken(idEv, { texto: 'P\nA. a\nB. b\nANSWER: A' });
  const asig = svc.obtenerEvaluacion(idEv).id_asignatura;
  const g7 = svc.crearGrupo(asig, '7c');
  assert.equal(svc.crearGrupo(asig, '7C'), g7, 'no duplica el grupo');
  const s5 = svc.crearSesion({ id_evaluacion: idEv, grupo_nuevo: '5C' });
  const s7 = svc.crearSesion({ id_evaluacion: idEv, id_grupo: g7 });
  assert.equal(svc.obtenerSesion(s7).grupo, '7C');
  assert.equal(svc.obtenerSesion(s5).nombre_sesion, '5C · Examen U1');
  assert.deepEqual(svc.listarAsignaturas().find(a => a.id_asignatura === asig).grupos.map(g => g.nombre), ['5C', '7C']);
  const otraAsig = svc.crearAsignatura('Redes');
  const gOtro = svc.crearGrupo(otraAsig, '3A');
  assert.throws(() => svc.crearSesion({ id_evaluacion: idEv, id_grupo: gOtro }), /otra asignatura/);
  svc.eliminarGrupo(g7);
  assert.equal(svc.obtenerSesion(s7).id_grupo, null, 'la sesión se conserva sin grupo');
  db.close();
});

test('CB-38 carpetas de grupo: la actividad vive en un grupo y se puede mover', () => {
  const db = abrir(':memory:'); const svc = crearServicio(db);
  const tic = svc.crearAsignatura('Tecnologías emergentes');
  const g7 = svc.crearGrupo(tic, '7C');
  const idEv = svc.crearEvaluacion({ titulo: 'Examen', id_asignatura: tic, id_grupo: g7 });
  svc.importarAiken(idEv, { texto: 'P\nA. a\nB. b\nANSWER: A' });
  assert.equal(svc.obtenerEvaluacion(idEv).grupo, '7C');
  assert.equal(svc.listarGrupos(tic)[0].num_evaluaciones, 1);
  const s = svc.crearSesion({ id_evaluacion: idEv });
  assert.equal(svc.obtenerSesion(s).grupo, '7C', 'la sesión toma el grupo de la actividad');
  svc.moverEvaluacion(idEv, { id_asignatura: tic, grupo_nuevo: '5C' });
  assert.equal(svc.obtenerEvaluacion(idEv).grupo, '5C');
  const redes = svc.crearAsignatura('Redes');
  assert.throws(() => svc.moverEvaluacion(idEv, { id_asignatura: redes, id_grupo: g7 }), /otra asignatura/);
  svc.moverEvaluacion(idEv, { id_asignatura: redes });
  const e = svc.obtenerEvaluacion(idEv);
  assert.equal(e.asignatura, 'Redes'); assert.equal(e.id_grupo, null);
  svc.editarEvaluacion(idEv, { titulo: 'Examen 2', id_asignatura: tic });
  assert.equal(svc.obtenerEvaluacion(idEv).id_grupo, null);
  db.close();
});
