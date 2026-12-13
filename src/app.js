// Servidor HTTP (API REST + archivos estáticos de la PWA) y servidor WebSocket (Socket.IO).
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { abrir, verificarPassword, hashPassword } = require('./db');
const { crearServicio } = require('./servicio');
const { aCSV, aXLSX } = require('./reportes');
const { ipsLocales, ipPrincipal } = require('./red');
const { servirPublico } = require('./recursos');
const { promptAiken } = require('./aiken');

function crearApp({ dbPath, puerto } = {}) {
  const db = abrir(dbPath);
  const svc = crearServicio(db);
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { serveClient: false, pingInterval: 10000, pingTimeout: 8000, maxHttpBufferSize: 1e5 });
  const sesionesDocente = new Map(); // token -> { id_docente, nombre }

  app.use(express.json({ limit: '200kb' }));
  app.use(servirPublico()); // interfaz del alumno y del docente (también dentro del .exe)

  const ok = (res, data) => res.json({ ok: true, ...data });
  const envolver = fn => async (req, res) => {
    try { await fn(req, res); } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  };
  const urlBase = () => `http://${ipPrincipal()}:${server.address() ? server.address().port : puerto}`;

  // ---------- Autenticación del docente ----------
  function tokenDe(req) {
    const h = req.headers.authorization || '';
    return h.startsWith('Bearer ') ? h.slice(7) : (req.query.t || '');
  }
  function soloDocente(req, res, next) {
    const s = sesionesDocente.get(tokenDe(req));
    if (!s) return res.status(401).json({ ok: false, error: 'Sesión de docente no válida' });
    req.docente = s;
    next();
  }

  app.post('/api/login', envolver((req, res) => {
    const { usuario, password } = req.body || {};
    const d = db.prepare('SELECT * FROM Docentes WHERE usuario=?').get(String(usuario || ''));
    if (!d || !verificarPassword(String(password || ''), d.password_hash)) throw new Error('Usuario o contraseña incorrectos');
    const token = crypto.randomBytes(24).toString('hex');
    sesionesDocente.set(token, { id_docente: d.id_docente, nombre: d.nombre, usuario: d.usuario });
    svc.log('login_docente', d.usuario);
    ok(res, { token, nombre: d.nombre, password_inicial: verificarPassword('docente123', d.password_hash) });
  }));
  app.post('/api/docente/password', soloDocente, envolver((req, res) => {
    const { actual, nueva } = req.body || {};
    const d = db.prepare('SELECT * FROM Docentes WHERE id_docente=?').get(req.docente.id_docente);
    if (!verificarPassword(String(actual || ''), d.password_hash)) throw new Error('La contraseña actual no coincide');
    if (!nueva || String(nueva).length < 6) throw new Error('La nueva contraseña debe tener al menos 6 caracteres');
    db.prepare('UPDATE Docentes SET password_hash=? WHERE id_docente=?').run(hashPassword(String(nueva)), d.id_docente);
    ok(res, {});
  }));

  // ---------- Información del servidor ----------
  app.get('/api/info', (req, res) => ok(res, { url: urlBase(), ips: ipsLocales(), hora: Date.now() }));

  // ---------- Asignaturas ----------
  app.get('/api/docente/asignaturas', soloDocente, (req, res) => ok(res, { asignaturas: svc.listarAsignaturas() }));
  app.post('/api/docente/asignaturas', soloDocente, envolver((req, res) => ok(res, { id: svc.crearAsignatura((req.body || {}).nombre) })));
  app.put('/api/docente/asignaturas/:id', soloDocente, envolver((req, res) => { svc.renombrarAsignatura(Number(req.params.id), (req.body || {}).nombre); ok(res, {}); }));
  app.delete('/api/docente/asignaturas/:id', soloDocente, envolver((req, res) => { svc.eliminarAsignatura(Number(req.params.id)); ok(res, {}); }));

  app.post('/api/docente/asignaturas/:id/grupos', soloDocente, envolver((req, res) => ok(res, { id: svc.crearGrupo(Number(req.params.id), (req.body || {}).nombre) })));
  app.post('/api/docente/grupos', soloDocente, envolver((req, res) => ok(res, { id: svc.crearGrupo(null, (req.body || {}).nombre) })));
  app.put('/api/docente/grupos/:id', soloDocente, envolver((req, res) => { svc.renombrarGrupo(Number(req.params.id), (req.body || {}).nombre); ok(res, {}); }));
  app.delete('/api/docente/grupos/:id', soloDocente, envolver((req, res) => { svc.eliminarGrupo(Number(req.params.id)); ok(res, {}); }));
  app.get('/api/docente/grupos', soloDocente, (req, res) => ok(res, { grupos: svc.listarGrupos(req.query.asignatura === 'sin' ? null : req.query.asignatura ? Number(req.query.asignatura) : undefined) }));

  // ---------- Importación AIKEN ----------
  app.get('/api/docente/aiken/prompt', soloDocente, (req, res) => ok(res, { prompt: promptAiken({
    tema: String(req.query.tema || '').trim() || '[TEMA]', cantidad: Math.max(1, Math.min(100, parseInt(req.query.cantidad, 10) || 10)),
    encuesta: req.query.encuesta === '1' }) }));
  app.post('/api/docente/evaluaciones/:id/importar', soloDocente, envolver((req, res) =>
    ok(res, svc.importarAiken(Number(req.params.id), req.body || {}))));

  // ---------- CRUD de evaluaciones y preguntas ----------
  app.get('/api/docente/evaluaciones', soloDocente, (req, res) => ok(res, { evaluaciones: svc.listarEvaluaciones() }));
  app.post('/api/docente/evaluaciones', soloDocente, envolver((req, res) => ok(res, { id: svc.crearEvaluacion(req.body || {}) })));
  app.get('/api/docente/evaluaciones/:id', soloDocente, envolver((req, res) => {
    const e = svc.obtenerEvaluacion(Number(req.params.id));
    if (!e) throw new Error('No encontrada');
    ok(res, { evaluacion: e });
  }));
  app.put('/api/docente/evaluaciones/:id', soloDocente, envolver((req, res) => { svc.editarEvaluacion(Number(req.params.id), req.body || {}); ok(res, {}); }));
  app.delete('/api/docente/evaluaciones/:id', soloDocente, envolver((req, res) => { svc.eliminarEvaluacion(Number(req.params.id)); ok(res, {}); }));
  app.put('/api/docente/evaluaciones/:id/mover', soloDocente, envolver((req, res) => { svc.moverEvaluacion(Number(req.params.id), req.body || {}); ok(res, {}); }));
  app.post('/api/docente/evaluaciones/:id/duplicar', soloDocente, envolver((req, res) => ok(res, { id: svc.duplicarEvaluacion(Number(req.params.id)) })));
  app.post('/api/docente/evaluaciones/:id/preguntas', soloDocente, envolver((req, res) =>
    ok(res, { id: svc.guardarPregunta(Number(req.params.id), req.body || {}) })));
  app.put('/api/docente/evaluaciones/:id/preguntas/:idp', soloDocente, envolver((req, res) =>
    ok(res, { id: svc.guardarPregunta(Number(req.params.id), req.body || {}, Number(req.params.idp)) })));
  app.delete('/api/docente/preguntas/:idp', soloDocente, envolver((req, res) => { svc.eliminarPregunta(Number(req.params.idp)); ok(res, {}); }));

  // ---------- Sesiones ----------
  app.get('/api/docente/sesiones', soloDocente, (req, res) => ok(res, { sesiones: svc.listarSesiones() }));
  app.post('/api/docente/sesiones', soloDocente, envolver((req, res) => {
    const id = svc.crearSesion(req.body || {});
    ok(res, { id, sesion: svc.obtenerSesion(id) });
  }));
  app.get('/api/docente/sesiones/:id', soloDocente, envolver((req, res) => {
    const p = svc.panel(Number(req.params.id));
    if (!p) throw new Error('No encontrada');
    ok(res, { panel: p, url: `${urlBase()}/?pin=${p.sesion.codigo_acceso}` });
  }));
  app.post('/api/docente/sesiones/:id/iniciar', soloDocente, envolver((req, res) => {
    const id = Number(req.params.id);
    svc.iniciarSesion(id);
    io.to(`ses:${id}`).emit('inicio', infoAlumno(svc.obtenerSesion(id)));
    emitirPanel(id, true);
    ok(res, {});
  }));
  app.post('/api/docente/sesiones/:id/finalizar', soloDocente, envolver((req, res) => {
    finalizar(Number(req.params.id));
    ok(res, {});
  }));
  app.put('/api/docente/sesiones/:id/opciones', soloDocente, envolver((req, res) => {
    const id = Number(req.params.id);
    svc.actualizarOpciones(id, req.body || {});
    io.to(`ses:${id}`).emit('actualizar', infoAlumno(svc.obtenerSesion(id)));
    emitirPanel(id, true);
    ok(res, {});
  }));
  function finalizar(id) {
    svc.finalizarSesion(id);
    io.to(`ses:${id}`).emit('finalizada');
    emitirPanel(id, true);
  }
  // Cierre automático cuando se cumple la duración configurada.
  const vigilante = setInterval(() => {
    try { for (const id of svc.sesionesVencidas()) { finalizar(id); svc.log('sesion_cerrada_por_tiempo', `sesion=${id}`); } }
    catch (e) { /* la base pudo cerrarse al apagar */ }
  }, 1000);
  vigilante.unref();
  app.delete('/api/docente/sesiones/:id', soloDocente, envolver((req, res) => { svc.eliminarSesion(Number(req.params.id)); ok(res, {}); }));

  app.get('/api/docente/sesiones/:id/qr.svg', soloDocente, envolver(async (req, res) => {
    const s = svc.obtenerSesion(Number(req.params.id));
    if (!s) throw new Error('No encontrada');
    const svg = await QRCode.toString(`${urlBase()}/?pin=${s.codigo_acceso}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').send(svg);
  }));

  app.get('/api/docente/sesiones/:id/reporte.:fmt', soloDocente, envolver(async (req, res) => {
    const id = Number(req.params.id);
    const s = svc.obtenerSesion(id);
    if (!s) throw new Error('No encontrada');
    const filas = svc.filasReporte(id);
    const limpio = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '_');
    const nombre = `resultados_${limpio(s.nombre_sesion)}_${s.codigo_acceso}`.slice(0, 90);
    if (req.params.fmt === 'csv') {
      res.setHeader('Content-Disposition', `attachment; filename="${nombre}.csv"`);
      res.type('text/csv; charset=utf-8').send(aCSV(filas, s.escala, s.tipo_actividad === 'encuesta'));
    } else if (req.params.fmt === 'xlsx') {
      const buf = await aXLSX(filas, svc.panel(id), s.escala);
      res.setHeader('Content-Disposition', `attachment; filename="${nombre}.xlsx"`);
      res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(buf));
    } else throw new Error('Formato no soportado');
  }));

  // ---------- Endpoints del alumno ----------
  app.get('/api/sesion/:pin', envolver((req, res) => {
    const s = svc.sesionPorPin(req.params.pin);
    if (!s) throw new Error('PIN no válido');
    ok(res, { sesion: { ...infoAlumno(s), modo_registro: s.modo_registro } });
  }));
  app.post('/api/ingresar', envolver((req, res) => {
    const r = svc.ingresar(req.body || {});
    emitirPanel(r.id_sesion);
    ok(res, r);
  }));

  // Datos de la sesión que puede conocer el alumno (sin respuestas ni datos de otros).
  function infoAlumno(s) {
    return { nombre_sesion: s.nombre_sesion, titulo: s.titulo, estado: s.estado, contrarreloj: !!s.contrarreloj,
      tipo_actividad: s.tipo_actividad, asignatura: s.asignatura, reloj: svc.reloj(s),
      conteo: s.mostrar_conteo ? svc.conteo(s.id_sesion) : null };
  }

  // ---------- Tiempo real ----------
  const pendientes = new Map();
  const enLinea = new Map(); // id_sesion -> Map(id_participante -> nº de sockets)
  function emitirPanel(idSesion, inmediato) {
    const enviar = () => {
      pendientes.delete(idSesion);
      const p = svc.panel(idSesion);
      if (!p) return;
      const conectados = enLinea.get(idSesion) || new Map();
      p.participantes.forEach(x => { x.en_linea = (conectados.get(x.id_participante) || 0) > 0; });
      io.to(`doc:${idSesion}`).emit('panel', p);
      if (p.sesion.mostrar_conteo) io.to(`ses:${idSesion}`).emit('conteo', svc.conteo(idSesion));
      // Encuestas con resultados visibles: quien ya terminó ve las barras actualizarse en vivo.
      if (p.sesion.tipo_actividad === 'encuesta' && p.sesion.mostrar_resultados) io.to(`ses:${idSesion}`).emit('refrescar');
    };
    if (inmediato) { clearTimeout(pendientes.get(idSesion)); return enviar(); }
    if (!pendientes.has(idSesion)) pendientes.set(idSesion, setTimeout(enviar, 400)); // agrupa actualizaciones
  }

  io.on('connection', socket => {
    const auth = socket.handshake.auth || {};
    socket.on('hora', cb => typeof cb === 'function' && cb(Date.now()));

    if (auth.rol === 'docente') {
      if (!sesionesDocente.get(auth.token)) { socket.emit('error_auth'); return socket.disconnect(true); }
      const id = Number(auth.id_sesion);
      socket.join(`doc:${id}`);
      emitirPanel(id, true);
      return;
    }

    // Alumno
    const part = svc.participantePorToken(auth.token);
    if (!part) { socket.emit('error_auth'); return socket.disconnect(true); }
    const idSes = part.id_sesion;
    const idPart = part.id_participante;
    socket.join(`ses:${idSes}`);
    if (!enLinea.has(idSes)) enLinea.set(idSes, new Map());
    const m = enLinea.get(idSes);
    m.set(idPart, (m.get(idPart) || 0) + 1);
    const s = svc.obtenerSesion(idSes);
    socket.emit('bienvenida', { nombre: part.nombres || part.nombre_alumno, sesion: infoAlumno(s) });
    emitirPanel(idSes);

    socket.on('siguiente', cb => {
      if (typeof cb !== 'function') return;
      try {
        const ses = svc.obtenerSesion(idSes);
        const p = svc.participantePorToken(auth.token);
        if (p.terminado || ses.estado === 'finalizada') return cb({ fin: true, resultado: svc.resultadoParticipante(idPart) });
        if (ses.estado === 'espera') return cb({ espera: true });
        const preg = svc.siguientePregunta(idPart);
        if (!preg) return cb({ fin: true, resultado: svc.resultadoParticipante(idPart) });
        cb({ pregunta: preg });
      } catch (e) { cb({ error: e.message }); }
    });

    socket.on('responder', (datos, cb) => {
      if (typeof cb !== 'function') return;
      try {
        const r = svc.responder(idPart, datos && datos.id_pregunta, datos && datos.respuesta);
        cb({ ok: true, resultado: r });
        emitirPanel(idSes);
      } catch (e) { cb({ ok: false, error: e.message }); }
    });

    socket.on('disconnect', () => {
      m.set(idPart, Math.max(0, (m.get(idPart) || 1) - 1));
      emitirPanel(idSes);
    });
  });

  function cerrar() {
    clearInterval(vigilante);
    io.close();
    server.close();
    db.close();
  }

  return { app, server, io, db, svc, cerrar };
}

module.exports = { crearApp };
