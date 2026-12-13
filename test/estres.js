// Prueba de estrés (load testing): simula N alumnos conectados simultáneamente por WebSocket.
//
// Uso:
//   node test/estres.js                         -> levanta un servidor temporal y prueba 40, 50 y 100 alumnos
//   node test/estres.js --alumnos 50            -> un solo escenario
//   node test/estres.js --url http://192.168.1.10:8080 --alumnos 50 --usuario docente --password docente123
//        (desde OTRA laptop conectada al Wi-Fi del aula, para medir la latencia real de la red inalámbrica)
//   --rafaga     todos responden al mismo tiempo (peor caso)
//   --json archivo.json   guarda resultados detallados
const { io } = require('socket.io-client');
const path = require('path');
const fs = require('fs');
const os = require('os');

const args = process.argv.slice(2);
const arg = (n, def) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : def; };
const bandera = n => args.includes(`--${n}`);

function percentil(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}
const prom = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const r1 = n => Math.round(n * 10) / 10;
const dormir = ms => new Promise(r => setTimeout(r, ms));

async function http(base, ruta, metodo = 'GET', cuerpo, token) {
  const r = await fetch(base + ruta, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`${ruta}: ${j.error}`);
  return j;
}

// Elige una respuesta aleatoria válida para cualquier tipo de pregunta.
function respuestaAleatoria(p) {
  const azar = arr => arr[Math.floor(Math.random() * arr.length)];
  if (p.tipo_pregunta === 'opcion_multiple' || p.tipo_pregunta === 'verdadero_falso') return { id_opcion: azar(p.opciones).id_opcion };
  if (p.tipo_pregunta === 'relacion') return { pares: Object.fromEntries(p.izquierda.map(o => [o.id_opcion, azar(p.derecha)])) };
  if (p.tipo_pregunta === 'ordenamiento') return { orden: [...p.opciones].sort(() => Math.random() - 0.5).map(o => o.id_opcion) };
  return null;
}

async function escenario(base, n, { usuario, password, rafaga, idEvaluacion, pidServidor }) {
  const { token } = await http(base, '/api/login', 'POST', { usuario, password });
  const { id: idSes, sesion } = await http(base, '/api/docente/sesiones', 'POST',
    { id_evaluacion: idEvaluacion, nombre_sesion: `Estrés ${n} alumnos${rafaga ? ' (ráfaga)' : ''}`, modo_registro: 'matriculado' }, token);
  const pin = sesion.codigo_acceso;

  const m = { registro: [], conexion: [], siguiente: [], responder: [], errores: [], desconexiones: 0, respuestas: 0 };
  const memoria = [];
  const muestreo = pidServidor ? setInterval(() => memoria.push(leerMemoria(pidServidor)), 250) : null;

  // 1) Registro y conexión simultánea de los N alumnos
  const t0 = Date.now();
  const alumnos = await Promise.all(Array.from({ length: n }, async (_, i) => {
    try {
      const a = Date.now();
      const r = await http(base, '/api/ingresar', 'POST', { pin, apellido_paterno: 'Prueba', apellido_materno: `Estrés${i + 1}`, nombres: `Alumno ${i + 1}`, matricula: `EST${String(i + 1).padStart(3, '0')}` });
      m.registro.push(Date.now() - a);
      const b = Date.now();
      const s = io(base, { auth: { rol: 'alumno', token: r.token }, transports: ['websocket'], reconnection: true, forceNew: true });
      await new Promise((ok, mal) => { s.once('connect', ok); s.once('connect_error', mal); setTimeout(() => mal(new Error('timeout conexión')), 15000); });
      m.conexion.push(Date.now() - b);
      s.on('disconnect', motivo => { if (motivo !== 'io client disconnect') m.desconexiones++; });
      return s;
    } catch (e) { m.errores.push(`conexión: ${e.message}`); return null; }
  }));
  const tConexion = Date.now() - t0;
  const conectados = alumnos.filter(Boolean);

  // 2) El docente inicia la evaluación
  await dormir(300);
  await http(base, `/api/docente/sesiones/${idSes}/iniciar`, 'POST', null, token);
  const tInicio = Date.now();

  const emitir = (s, ev, datos) => new Promise((ok, mal) => {
    const a = performance.now();
    const cb = r => ok({ r, ms: performance.now() - a });
    const t = setTimeout(() => mal(new Error(`timeout ${ev}`)), 15000);
    if (datos === undefined) s.emit(ev, r => { clearTimeout(t); cb(r); });
    else s.emit(ev, datos, r => { clearTimeout(t); cb(r); });
  });

  // 3) Cada alumno responde todas las preguntas
  await Promise.all(conectados.map(async s => {
    try {
      for (;;) {
        const { r, ms } = await emitir(s, 'siguiente');
        m.siguiente.push(ms);
        if (!r || r.fin || !r.pregunta) break;
        // Tiempo de "lectura": 0.5–3 s en modo normal; en ráfaga todos responden a la vez.
        if (!rafaga) await dormir(500 + Math.random() * 2500);
        const res = await emitir(s, 'responder', { id_pregunta: r.pregunta.id_pregunta, respuesta: respuestaAleatoria(r.pregunta) });
        m.responder.push(res.ms);
        if (!res.r.ok) m.errores.push(`respuesta: ${res.r.error}`); else m.respuestas++;
      }
    } catch (e) { m.errores.push(e.message); }
  }));
  const tRespuestas = Date.now() - tInicio;

  // 4) Verificación de integridad en la base de datos (vía panel del docente)
  const { panel } = await http(base, `/api/docente/sesiones/${idSes}`, 'GET', null, token);
  await http(base, `/api/docente/sesiones/${idSes}/finalizar`, 'POST', null, token);
  conectados.forEach(s => s.disconnect());
  if (muestreo) clearInterval(muestreo);
  const esperadas = conectados.length * panel.total_preguntas;
  const guardadas = panel.participantes.reduce((a, p) => a + p.contestadas, 0);

  const lat = arr => ({ promedio: r1(prom(arr)), p50: r1(percentil(arr, 50)), p95: r1(percentil(arr, 95)), p99: r1(percentil(arr, 99)), max: r1(Math.max(0, ...arr)) });
  return {
    escenario: `${n} alumnos${rafaga ? ' – ráfaga' : ''}`,
    alumnos: n,
    conectados: conectados.length,
    preguntas_por_alumno: panel.total_preguntas,
    respuestas_esperadas: esperadas,
    respuestas_guardadas: guardadas,
    errores: m.errores.length,
    detalle_errores: [...new Set(m.errores)].slice(0, 5),
    desconexiones_inesperadas: m.desconexiones,
    tiempo_conexion_total_ms: tConexion,
    duracion_respuestas_ms: tRespuestas,
    respuestas_por_segundo: r1(m.respuestas / (tRespuestas / 1000)),
    latencia_registro_ms: lat(m.registro),
    latencia_conexion_ws_ms: lat(m.conexion),
    latencia_siguiente_ms: lat(m.siguiente),
    latencia_responder_ms: lat(m.responder),
    memoria_servidor_mb: memoria.length ? { inicial: memoria[0], maxima: Math.max(...memoria) } : null,
  };
}

function leerMemoria(pid) {
  try {
    const st = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    return Math.round(Number(/VmRSS:\s+(\d+)/.exec(st)[1]) / 1024);
  } catch { return null; }
}

function imprimir(r) {
  const l = (t, o) => console.log(`   ${t.padEnd(26)} prom ${String(o.promedio).padStart(6)}  p50 ${String(o.p50).padStart(6)}  p95 ${String(o.p95).padStart(6)}  p99 ${String(o.p99).padStart(6)}  máx ${String(o.max).padStart(7)} ms`);
  console.log(`\n▶ ${r.escenario}`);
  console.log(`   Conectados: ${r.conectados}/${r.alumnos}   Respuestas guardadas: ${r.respuestas_guardadas}/${r.respuestas_esperadas}   Errores: ${r.errores}   Desconexiones: ${r.desconexiones_inesperadas}`);
  console.log(`   Conexión de todos: ${r.tiempo_conexion_total_ms} ms   Duración: ${(r.duracion_respuestas_ms / 1000).toFixed(1)} s   Rendimiento: ${r.respuestas_por_segundo} resp/s`);
  l('Registro (HTTP)', r.latencia_registro_ms);
  l('Conexión WebSocket', r.latencia_conexion_ws_ms);
  l('Obtener pregunta', r.latencia_siguiente_ms);
  l('Enviar respuesta', r.latencia_responder_ms);
  if (r.memoria_servidor_mb) console.log(`   Memoria del servidor: ${r.memoria_servidor_mb.inicial} → ${r.memoria_servidor_mb.maxima} MB (máx)`);
}

(async () => {
  let base = arg('url');
  let servidor = null;
  let pid = null;
  if (!base) {
    // Levanta un servidor propio en un proceso aparte con una base de datos temporal.
    const { fork } = require('child_process');
    const dbTmp = path.join(os.tmpdir(), `estres_${Date.now()}.db`);
    servidor = fork(path.join(__dirname, '..', 'server.js'), [], { env: { ...process.env, PORT: '18080', DB_PATH: dbTmp }, silent: true });
    pid = servidor.pid;
    base = 'http://127.0.0.1:18080';
    for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/info'); break; } catch { await dormir(100); } }
  }
  const opciones = { usuario: arg('usuario', 'docente'), password: arg('password', 'docente123'), idEvaluacion: Number(arg('evaluacion', 1)), pidServidor: pid };
  const lista = arg('alumnos') ? [{ n: Number(arg('alumnos')), rafaga: bandera('rafaga') }]
    : [{ n: 40, rafaga: false }, { n: 50, rafaga: false }, { n: 50, rafaga: true }, { n: 100, rafaga: true }];

  console.log(`Prueba de estrés contra ${base}  (${os.cpus()[0].model.trim()}, ${os.cpus().length} núcleos, Node ${process.version})`);
  const resultados = [];
  for (const e of lista) {
    const r = await escenario(base, e.n, { ...opciones, rafaga: e.rafaga });
    imprimir(r);
    resultados.push(r);
    await dormir(500);
  }
  const salida = arg('json');
  if (salida) fs.writeFileSync(salida, JSON.stringify({ fecha: new Date().toISOString(), base, equipo: { cpu: os.cpus()[0].model.trim(), nucleos: os.cpus().length, ram_gb: Math.round(os.totalmem() / 2 ** 30), node: process.version, so: `${os.type()} ${os.release()}` }, resultados }, null, 2));
  if (servidor) servidor.kill();
  const fallo = resultados.some(r => r.errores || r.respuestas_guardadas !== r.respuestas_esperadas);
  console.log(fallo ? '\n✗ Se detectaron errores.' : '\n✓ Todas las respuestas se registraron sin errores.');
  process.exit(fallo ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
