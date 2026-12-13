// Pruebas funcionales de integración servidor-cliente (Punto 7).
// Levanta un servidor temporal y ejercita la API REST y los WebSockets como lo haría la PWA.
// Uso: node test/funcional.js
const { io } = require('socket.io-client');
const path = require('path');
const os = require('os');
const { fork } = require('child_process');

const PUERTO = 18181;
const BASE = `http://127.0.0.1:${PUERTO}`;
const dormir = ms => new Promise(r => setTimeout(r, ms));
const resultados = [];

async function caso(id, nombre, fn) {
  const t = Date.now();
  try { const nota = await fn(); resultados.push({ id, nombre, ok: true, nota: nota || '', ms: Date.now() - t }); }
  catch (e) { resultados.push({ id, nombre, ok: false, nota: e.message, ms: Date.now() - t }); }
}
function afirmar(cond, msg) { if (!cond) throw new Error(msg); }
async function http(ruta, metodo = 'GET', cuerpo, token) {
  const r = await fetch(BASE + ruta, { method: metodo, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const tipo = r.headers.get('content-type') || '';
  return { status: r.status, tipo, cuerpo: tipo.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
}
const conectar = token => new Promise((ok, mal) => {
  const s = io(BASE, { auth: { rol: 'alumno', token }, transports: ['websocket'], forceNew: true });
  s.once('connect', () => ok(s)); s.once('connect_error', mal);
});
const emitir = (s, ev, d) => new Promise(ok => (d === undefined ? s.emit(ev, ok) : s.emit(ev, d, ok)));

(async () => {
  const srv = fork(path.join(__dirname, '..', 'server.js'), [], { env: { ...process.env, PORT: String(PUERTO), DB_PATH: path.join(os.tmpdir(), `func_${Date.now()}.db`) }, silent: true });
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/info'); break; } catch { await dormir(100); } }
  let token, idSes, pin, alumno, s1;

  await caso('PF-01', 'Login de docente con credenciales válidas', async () => {
    const r = await http('/api/login', 'POST', { usuario: 'docente', password: 'docente123' });
    afirmar(r.cuerpo.ok && r.cuerpo.token, 'sin token'); token = r.cuerpo.token;
  });
  await caso('PF-02', 'Login rechazado con contraseña incorrecta', async () => {
    const r = await http('/api/login', 'POST', { usuario: 'docente', password: 'x' });
    afirmar(!r.cuerpo.ok, 'debió rechazar');
  });
  await caso('PF-03', 'Endpoints del docente protegidos sin token (401)', async () => {
    const r = await http('/api/docente/evaluaciones');
    afirmar(r.status === 401, `status ${r.status}`);
  });
  await caso('PF-04', 'CRUD: crear evaluación y pregunta, validar pregunta incompleta', async () => {
    const e = await http('/api/docente/evaluaciones', 'POST', { titulo: 'Prueba funcional' }, token);
    const mala = await http(`/api/docente/evaluaciones/${e.cuerpo.id}/preguntas`, 'POST', { tipo_pregunta: 'opcion_multiple', texto_pregunta: 'X', opciones: [{ texto_opcion: 'a' }, { texto_opcion: 'b' }] }, token);
    afirmar(!mala.cuerpo.ok && /correcta/.test(mala.cuerpo.error), 'debió exigir opción correcta');
    const buena = await http(`/api/docente/evaluaciones/${e.cuerpo.id}/preguntas`, 'POST', { tipo_pregunta: 'verdadero_falso', texto_pregunta: '2+2=4', opciones: [{ texto_opcion: 'Verdadero', es_correcta: true }, { texto_opcion: 'Falso' }] }, token);
    afirmar(buena.cuerpo.ok, buena.cuerpo.error);
    const ed = await http(`/api/docente/evaluaciones/${e.cuerpo.id}/preguntas/${buena.cuerpo.id}`, 'PUT', { tipo_pregunta: 'verdadero_falso', texto_pregunta: '2+2=5', opciones: [{ texto_opcion: 'Verdadero' }, { texto_opcion: 'Falso', es_correcta: true }] }, token);
    afirmar(ed.cuerpo.ok, 'no editó');
    const del = await http(`/api/docente/evaluaciones/${e.cuerpo.id}`, 'DELETE', null, token);
    afirmar(del.cuerpo.ok, 'no eliminó');
  });
  await caso('PF-05', 'Crear sesión genera PIN de 6 dígitos y código QR', async () => {
    const r = await http('/api/docente/sesiones', 'POST', { id_evaluacion: 1, nombre_sesion: 'Funcional', modo_registro: 'matriculado' }, token);
    idSes = r.cuerpo.id; pin = r.cuerpo.sesion.codigo_acceso;
    afirmar(/^\d{6}$/.test(pin), 'PIN inválido');
    const qr = await http(`/api/docente/sesiones/${idSes}/qr.svg`, 'GET', null, token);
    afirmar(qr.tipo.includes('svg') && qr.cuerpo.toString().includes('<svg'), 'QR no generado');
  });
  await caso('PF-06', 'Alumno: PIN inexistente es rechazado', async () => {
    const r = await http('/api/sesion/000000');
    afirmar(!r.cuerpo.ok, 'debió rechazar');
  });
  const CARLOS = { apellido_paterno: 'Ruiz', apellido_materno: 'Méndez', nombres: 'Carlos', matricula: 'F001' };
  await caso('PF-07', 'Alumno: registro exige apellido paterno, nombre(s) y número de control', async () => {
    const r = await http('/api/ingresar', 'POST', { pin, apellido_paterno: 'Ruiz', nombres: 'Carlos' });
    afirmar(!r.cuerpo.ok, 'debió exigir matrícula');
    const r2 = await http('/api/ingresar', 'POST', { pin, apellido_paterno: '', nombres: 'Carlos', matricula: 'F001' });
    afirmar(!r2.cuerpo.ok && /paterno/.test(r2.cuerpo.error), 'debió exigir apellido paterno');
    const ok = await http('/api/ingresar', 'POST', { pin, ...CARLOS });
    afirmar(ok.cuerpo.ok, ok.cuerpo.error); alumno = ok.cuerpo;
  });
  await caso('PF-08', 'Alumno conectado por WebSocket queda en sala de espera', async () => {
    s1 = await conectar(alumno.token);
    const r = await emitir(s1, 'siguiente');
    afirmar(r.espera === true, JSON.stringify(r));
  });
  await caso('PF-09', 'Al iniciar, el servidor notifica a los alumnos (evento "inicio")', async () => {
    const llego = new Promise(ok => s1.once('inicio', ok));
    await http(`/api/docente/sesiones/${idSes}/iniciar`, 'POST', null, token);
    await Promise.race([llego, dormir(2000).then(() => { throw new Error('no llegó el evento'); })]);
  });
  let p1;
  await caso('PF-10', 'La pregunta enviada no revela la respuesta correcta', async () => {
    p1 = (await emitir(s1, 'siguiente')).pregunta;
    const txt = JSON.stringify(p1);
    afirmar(p1 && !/es_correcta|orden_correcto|"pareja"/.test(txt), 'se filtró la solución');
  });
  await caso('PF-11', 'Reconexión: el alumno recupera la MISMA pregunta y el temporizador no se reinicia', async () => {
    s1.disconnect(); await dormir(1200);
    s1 = await conectar(alumno.token);
    const p = (await emitir(s1, 'siguiente')).pregunta;
    afirmar(p.id_pregunta === p1.id_pregunta, 'cambió la pregunta');
    afirmar(p.servida_en === p1.servida_en, 'el temporizador se reinició');
    return `transcurridos ${Date.now() - p.servida_en} ms desde que se mostró`;
  });
  await caso('PF-12', 'Retroalimentación inmediata incluye resultado, solución y progreso', async () => {
    const r = await emitir(s1, 'responder', { id_pregunta: p1.id_pregunta, respuesta: null });
    afirmar(r.ok && r.resultado.solucion && r.resultado.progreso.contestadas === 1, JSON.stringify(r));
  });
  await caso('PF-13', 'Una pregunta no se puede responder dos veces', async () => {
    const r = await emitir(s1, 'responder', { id_pregunta: p1.id_pregunta, respuesta: null });
    afirmar(!r.ok && /ya fue respondida/.test(r.error), JSON.stringify(r));
  });
  await caso('PF-14', 'Mismo número de control en otro dispositivo continúa la misma participación', async () => {
    const r = await http('/api/ingresar', 'POST', { pin, ...CARLOS });
    afirmar(r.cuerpo.id_participante === alumno.id_participante, 'creó un registro duplicado');
  });
  await caso('PF-15', 'Panel docente refleja el progreso del alumno', async () => {
    const r = await http(`/api/docente/sesiones/${idSes}`, 'GET', null, token);
    const a = r.cuerpo.panel.participantes.find(x => x.id_participante === alumno.id_participante);
    afirmar(a && a.contestadas === 1, JSON.stringify(a));
  });
  await caso('PF-16', 'Finalizar sesión califica a quien no terminó y notifica (evento "finalizada")', async () => {
    const llego = new Promise(ok => s1.once('finalizada', ok));
    await http(`/api/docente/sesiones/${idSes}/finalizar`, 'POST', null, token);
    await llego;
    const r = await emitir(s1, 'siguiente');
    afirmar(r.fin && r.resultado && typeof r.resultado.calificacion_final === 'number', 'sin resultado');
    afirmar(!('top' in r.resultado), 'el alumno no debe ver las calificaciones de otros');
    return `calificación ${r.resultado.calificacion_final} (solo la propia)`;
  });
  await caso('PF-17', 'No se permite ingresar a una sesión finalizada', async () => {
    const r = await http('/api/ingresar', 'POST', { pin, apellido_paterno: 'Tarde', nombres: 'Alguien', matricula: 'F999' });
    afirmar(!r.cuerpo.ok, 'permitió ingresar');
  });
  await caso('PF-18', 'CSV alfabético (paterno, materno, nombre) solo con la calificación', async () => {
    const r = await http(`/api/docente/sesiones/${idSes}/reporte.csv`, 'GET', null, token);
    const txt = r.cuerpo.toString();
    for (const c of ['Apellido paterno', 'Apellido materno', 'Nombre(s)', 'Número de control', 'Calificación'])
      afirmar(txt.includes(c), `falta columna ${c}`);
    for (const c of ['Respuestas seleccionadas', 'Errores', 'Puntuación', 'Aciertos'])
      afirmar(!txt.includes(c), `sobra columna ${c}`);
    afirmar(txt.includes('Ruiz,Méndez,Carlos,F001'), 'renglón del alumno incorrecto');
  });
  await caso('PF-19', 'Exportación XLSX válida (archivo ZIP de Office)', async () => {
    const r = await http(`/api/docente/sesiones/${idSes}/reporte.xlsx`, 'GET', null, token);
    afirmar(r.cuerpo.slice(0, 2).toString() === 'PK', 'no es XLSX');
    return `${r.cuerpo.length} bytes`;
  });
  await caso('PF-20', 'Token de alumno inválido es desconectado', async () => {
    const s = io(BASE, { auth: { rol: 'alumno', token: 'falso' }, transports: ['websocket'], forceNew: true });
    await new Promise(ok => s.once('error_auth', ok));
    s.close();
  });

  await caso('PF-21', 'Importar preguntas en formato AIKEN (vista previa e importación) en una asignatura', async () => {
    const e = await http('/api/docente/evaluaciones', 'POST', { titulo: 'AIKEN', asignatura_nueva: 'Programación', tipo_actividad: 'examen' }, token);
    const texto = '¿2+2?\nA. 3\nB. 4\nANSWER: B\n\nIncompleta\nA. x\nB. y';
    const prev = await http(`/api/docente/evaluaciones/${e.cuerpo.id}/importar`, 'POST', { texto, vista_previa: true }, token);
    afirmar(prev.cuerpo.preguntas.length === 1 && prev.cuerpo.errores.length === 1, JSON.stringify(prev.cuerpo));
    const imp = await http(`/api/docente/evaluaciones/${e.cuerpo.id}/importar`, 'POST', { texto }, token);
    afirmar(imp.cuerpo.importadas === 1, 'no importó');
    const asig = await http('/api/docente/asignaturas', 'GET', null, token);
    afirmar(asig.cuerpo.asignaturas.some(a => a.nombre === 'Programación' && a.num_evaluaciones === 1), 'asignatura no creada');
    return '1 importada, 1 error reportado';
  });
  await caso('PF-22', 'El docente habilita la clasificación al final y el alumno la recibe en vivo', async () => {
    const llego = new Promise(ok => s1.once('actualizar', ok));
    await http(`/api/docente/sesiones/${idSes}/opciones`, 'PUT', { mostrar_ranking: true }, token);
    await Promise.race([llego, dormir(2000).then(() => { throw new Error('no llegó "actualizar"'); })]);
    const r = await emitir(s1, 'siguiente');
    afirmar(Array.isArray(r.resultado.top) && r.resultado.top.length === 1, JSON.stringify(r.resultado));
  });

  s1 && s1.disconnect();
  srv.kill();
  const ok = resultados.filter(r => r.ok).length;
  for (const r of resultados) console.log(`${r.ok ? '✓' : '✗'} ${r.id}  ${r.nombre}${r.nota ? `  — ${r.nota}` : ''}`);
  console.log(`\n${ok}/${resultados.length} casos aprobados`);
  if (process.argv.includes('--json')) require('fs').writeFileSync(process.argv[process.argv.indexOf('--json') + 1], JSON.stringify(resultados, null, 2));
  process.exit(ok === resultados.length ? 0 : 1);
})();
