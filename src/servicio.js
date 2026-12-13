// Lógica de negocio: evaluaciones, sesiones, participantes, motor de evaluación y resultados.
const crypto = require('crypto');
const { evaluarRespuesta, resumenFinal, solucion, aplicarPesos } = require('./calificacion');
const { barajar, semillaDe } = require('./aleatorio');
const { parsearAiken } = require('./aiken');

const TIPOS_ACTIVIDAD = ['examen', 'practica', 'encuesta'];
const CRONOMETROS = ['ninguno', 'transcurrido', 'restante'];
const colador = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
// Orden alfabético por apellido paterno, materno y nombre(s).
function compararAlumnos(a, b) {
  return colador.compare(a.apellido_paterno || '', b.apellido_paterno || '')
    || colador.compare(a.apellido_materno || '', b.apellido_materno || '')
    || colador.compare(a.nombres || a.nombre_alumno || '', b.nombres || b.nombre_alumno || '');
}
const limpiar = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function crearServicio(db) {
  const q = {
    preguntasDeEval: db.prepare('SELECT * FROM Preguntas WHERE id_evaluacion=? ORDER BY orden, id_pregunta'),
    opcionesDePreg: db.prepare('SELECT * FROM Opciones WHERE id_pregunta=? ORDER BY id_opcion'),
    sesion: db.prepare(`SELECT s.*, e.titulo, e.escala, e.modo_puntaje, e.tipo_actividad, e.id_asignatura, a.nombre asignatura, g.nombre grupo FROM Sesiones s JOIN Evaluaciones e USING(id_evaluacion) LEFT JOIN Asignaturas a ON a.id_asignatura=e.id_asignatura LEFT JOIN Grupos g ON g.id_grupo=s.id_grupo WHERE id_sesion=?`),
    sesionPorPin: db.prepare(`SELECT s.*, e.titulo, e.escala, e.modo_puntaje, e.tipo_actividad, e.id_asignatura, a.nombre asignatura, g.nombre grupo FROM Sesiones s JOIN Evaluaciones e USING(id_evaluacion) LEFT JOIN Asignaturas a ON a.id_asignatura=e.id_asignatura LEFT JOIN Grupos g ON g.id_grupo=s.id_grupo WHERE codigo_acceso=?`),
    participante: db.prepare('SELECT * FROM Participantes WHERE id_participante=?'),
    partPorToken: db.prepare('SELECT * FROM Participantes WHERE token=?'),
    respuestasDe: db.prepare('SELECT * FROM Respuestas_Detalle WHERE id_participante=?'),
    insResp: db.prepare(`INSERT OR IGNORE INTO Respuestas_Detalle
      (id_participante, id_pregunta, id_opcion_seleccionada, respuesta_json, es_correcta, puntaje, tiempo_utilizado)
      VALUES (?,?,?,?,?,?,?)`),
    log: db.prepare('INSERT INTO Bitacora (evento, detalle, latencia_ms) VALUES (?,?,?)'),
  };

  // Caché en memoria de preguntas por evaluación (se invalida al editar).
  const cacheEval = new Map();
  function preguntasCompletas(idEvaluacion) {
    if (!cacheEval.has(idEvaluacion)) {
      const cfg = db.prepare('SELECT escala, modo_puntaje FROM Evaluaciones WHERE id_evaluacion=?').get(idEvaluacion) || {};
      const ps = q.preguntasDeEval.all(idEvaluacion).map(p => ({ ...p, opciones: q.opcionesDePreg.all(p.id_pregunta) }));
      cacheEval.set(idEvaluacion, aplicarPesos(ps, cfg));
    }
    return cacheEval.get(idEvaluacion);
  }
  function invalidar(idEvaluacion) { cacheEval.delete(Number(idEvaluacion)); }

  // Momento (ms del servidor) en que se mostró cada pregunta a cada alumno: base del temporizador sincronizado.
  const servidas = new Map(); // `${idPart}:${idPreg}` -> ms

  // ---------- Asignaturas ----------
  function listarAsignaturas() {
    return db.prepare(`SELECT a.*, (SELECT COUNT(*) FROM Evaluaciones e WHERE e.id_asignatura=a.id_asignatura) num_evaluaciones
      FROM Asignaturas a ORDER BY a.nombre COLLATE NOCASE`).all()
      .map(a => ({ ...a, grupos: listarGrupos(a.id_asignatura) }));
  }
  function crearAsignatura(nombre) {
    nombre = limpiar(nombre, 80);
    if (!nombre) throw new Error('Escribe el nombre de la asignatura');
    const previa = db.prepare('SELECT id_asignatura FROM Asignaturas WHERE nombre=?').get(nombre);
    if (previa) return previa.id_asignatura;
    return Number(db.prepare('INSERT INTO Asignaturas (nombre) VALUES (?)').run(nombre).lastInsertRowid);
  }
  function renombrarAsignatura(id, nombre) {
    nombre = limpiar(nombre, 80);
    if (!nombre) throw new Error('Escribe el nombre de la asignatura');
    const otra = db.prepare('SELECT id_asignatura FROM Asignaturas WHERE nombre=? AND id_asignatura<>?').get(nombre, id);
    if (otra) throw new Error('Ya existe una asignatura con ese nombre');
    db.prepare('UPDATE Asignaturas SET nombre=? WHERE id_asignatura=?').run(nombre, id);
  }
  function eliminarAsignatura(id) {
    // Las evaluaciones no se borran: quedan "Sin asignatura".
    db.prepare('UPDATE Evaluaciones SET id_asignatura=NULL WHERE id_asignatura=?').run(id);
    db.prepare('UPDATE Sesiones SET id_grupo=NULL WHERE id_grupo IN (SELECT id_grupo FROM Grupos WHERE id_asignatura=?)').run(id);
    db.prepare('UPDATE Evaluaciones SET id_grupo=NULL WHERE id_grupo IN (SELECT id_grupo FROM Grupos WHERE id_asignatura=?)').run(id);
    db.prepare('DELETE FROM Grupos WHERE id_asignatura=?').run(id);
    db.prepare('DELETE FROM Asignaturas WHERE id_asignatura=?').run(id);
  }

  // ---------- Grupos de cada asignatura ----------
  function listarGrupos(idAsignatura) {
    const sql = `SELECT g.*, (SELECT COUNT(*) FROM Sesiones s WHERE s.id_grupo=g.id_grupo) num_sesiones,
      (SELECT COUNT(*) FROM Evaluaciones e WHERE e.id_grupo=g.id_grupo) num_evaluaciones FROM Grupos g`;
    return (idAsignatura === undefined ? db.prepare(`${sql} ORDER BY g.nombre COLLATE NOCASE`).all()
      : idAsignatura === null ? db.prepare(`${sql} WHERE g.id_asignatura IS NULL ORDER BY g.nombre COLLATE NOCASE`).all()
      : db.prepare(`${sql} WHERE g.id_asignatura=? ORDER BY g.nombre COLLATE NOCASE`).all(idAsignatura));
  }
  function crearGrupo(idAsignatura, nombre) {
    nombre = limpiar(nombre, 40).toUpperCase();
    if (!nombre) throw new Error('Escribe el nombre del grupo (ej. 7C)');
    const asig = idAsignatura ? Number(idAsignatura) : null;
    if (asig && !db.prepare('SELECT 1 FROM Asignaturas WHERE id_asignatura=?').get(asig)) throw new Error('La asignatura no existe');
    const previo = asig ? db.prepare('SELECT id_grupo FROM Grupos WHERE id_asignatura=? AND nombre=?').get(asig, nombre)
      : db.prepare('SELECT id_grupo FROM Grupos WHERE id_asignatura IS NULL AND nombre=?').get(nombre);
    if (previo) return previo.id_grupo;
    return Number(db.prepare('INSERT INTO Grupos (id_asignatura, nombre) VALUES (?,?)').run(asig, nombre).lastInsertRowid);
  }
  function renombrarGrupo(id, nombre) {
    nombre = limpiar(nombre, 40).toUpperCase();
    if (!nombre) throw new Error('Escribe el nombre del grupo');
    const g = db.prepare('SELECT * FROM Grupos WHERE id_grupo=?').get(id);
    if (!g) throw new Error('Grupo no encontrado');
    const otro = db.prepare('SELECT 1 FROM Grupos WHERE id_asignatura IS ? AND nombre=? AND id_grupo<>?').get(g.id_asignatura, nombre, id);
    if (otro) throw new Error('Ese grupo ya existe en la asignatura');
    db.prepare('UPDATE Grupos SET nombre=? WHERE id_grupo=?').run(nombre, id);
  }
  function eliminarGrupo(id) {
    // Las sesiones y sus resultados se conservan; solo quedan "sin grupo".
    db.prepare('UPDATE Sesiones SET id_grupo=NULL WHERE id_grupo=?').run(id);
    db.prepare('UPDATE Evaluaciones SET id_grupo=NULL WHERE id_grupo=?').run(id); // las actividades pasan a "sin grupo"
    db.prepare('DELETE FROM Grupos WHERE id_grupo=?').run(id);
  }

  // ---------- Evaluaciones y preguntas ----------
  function listarEvaluaciones() {
    return db.prepare(`SELECT e.*, a.nombre asignatura, g.nombre grupo, (SELECT COUNT(*) FROM Preguntas p WHERE p.id_evaluacion=e.id_evaluacion) num_preguntas,
      (SELECT COALESCE(SUM(puntaje_asignado),0) FROM Preguntas p WHERE p.id_evaluacion=e.id_evaluacion) suma_personalizada
      FROM Evaluaciones e LEFT JOIN Asignaturas a ON a.id_asignatura=e.id_asignatura LEFT JOIN Grupos g ON g.id_grupo=e.id_grupo
      ORDER BY id_evaluacion DESC`).all()
      .map(e => ({ ...e, puntaje_total: e.modo_puntaje === 'equitativo' ? (e.num_preguntas ? e.escala : 0) : e.suma_personalizada }));
  }
  function validarConfig({ escala, modo_puntaje, tipo_actividad, id_asignatura, asignatura_nueva }) {
    const esc = Number(escala) === 100 ? 100 : 10;
    const modo = modo_puntaje === 'personalizado' ? 'personalizado' : 'equitativo';
    const tipo = TIPOS_ACTIVIDAD.includes(tipo_actividad) ? tipo_actividad : 'examen';
    let asig = null;
    if (asignatura_nueva && String(asignatura_nueva).trim()) asig = crearAsignatura(asignatura_nueva);
    else if (id_asignatura) {
      asig = Number(id_asignatura);
      if (!db.prepare('SELECT 1 FROM Asignaturas WHERE id_asignatura=?').get(asig)) throw new Error('La asignatura no existe');
    }
    return { esc, modo, tipo, asig };
  }
  function obtenerEvaluacion(id) {
    const e = db.prepare(`SELECT e.*, a.nombre asignatura, g.nombre grupo FROM Evaluaciones e
      LEFT JOIN Asignaturas a ON a.id_asignatura=e.id_asignatura LEFT JOIN Grupos g ON g.id_grupo=e.id_grupo WHERE id_evaluacion=?`).get(id);
    if (!e) return null;
    return { ...e, preguntas: preguntasCompletas(Number(id)) };
  }
  function crearEvaluacion(datos) {
    const { titulo, descripcion } = datos;
    if (!titulo || !String(titulo).trim()) throw new Error('El título es obligatorio');
    const { esc, modo, tipo, asig } = validarConfig(datos);
    const grupo = resolverGrupo(asig, datos);
    const id = db.prepare('INSERT INTO Evaluaciones (titulo, descripcion, escala, modo_puntaje, tipo_actividad, id_asignatura, id_grupo) VALUES (?,?,?,?,?,?,?)')
      .run(String(titulo).trim(), descripcion || '', esc, modo, tipo, asig, grupo).lastInsertRowid;
    return Number(id);
  }
  // Grupo (carpeta) de una actividad: debe pertenecer a la misma asignatura.
  function resolverGrupo(asig, { id_grupo, grupo_nuevo }) {
    if (grupo_nuevo && String(grupo_nuevo).trim()) return crearGrupo(asig, grupo_nuevo);
    if (!id_grupo) return null;
    const g = db.prepare('SELECT * FROM Grupos WHERE id_grupo=?').get(Number(id_grupo));
    if (!g) throw new Error('El grupo no existe');
    if ((g.id_asignatura || null) !== (asig || null)) throw new Error('Ese grupo pertenece a otra asignatura');
    return g.id_grupo;
  }
  // Mover una actividad (examen, práctica o encuesta) a otra asignatura y/o grupo.
  function moverEvaluacion(id, datos) {
    const e = db.prepare('SELECT * FROM Evaluaciones WHERE id_evaluacion=?').get(id);
    if (!e) throw new Error('Actividad no encontrada');
    let asig = null;
    if (datos.asignatura_nueva && String(datos.asignatura_nueva).trim()) asig = crearAsignatura(datos.asignatura_nueva);
    else if (datos.id_asignatura) {
      asig = Number(datos.id_asignatura);
      if (!db.prepare('SELECT 1 FROM Asignaturas WHERE id_asignatura=?').get(asig)) throw new Error('La asignatura no existe');
    }
    const grupo = resolverGrupo(asig, datos);
    db.prepare('UPDATE Evaluaciones SET id_asignatura=?, id_grupo=? WHERE id_evaluacion=?').run(asig, grupo, id);
    invalidar(id);
  }
  function editarEvaluacion(id, datos) {
    const { titulo, descripcion } = datos;
    if (!titulo || !String(titulo).trim()) throw new Error('El título es obligatorio');
    const { esc, modo, tipo, asig } = validarConfig(datos);
    const actual = db.prepare('SELECT tipo_actividad FROM Evaluaciones WHERE id_evaluacion=?').get(id);
    if (actual && (actual.tipo_actividad === 'encuesta') !== (tipo === 'encuesta')) {
      const n = db.prepare('SELECT COUNT(*) n FROM Preguntas WHERE id_evaluacion=?').get(id).n;
      if (n) throw new Error('No se puede cambiar entre encuesta y evaluación cuando ya tiene preguntas. Duplícala o crea una nueva.');
    }
    // Si no se indica grupo se conserva el actual (cuando sigue siendo de la misma asignatura).
    const previo = db.prepare('SELECT id_grupo FROM Evaluaciones WHERE id_evaluacion=?').get(id) || {};
    let grupo;
    if (datos.id_grupo !== undefined || datos.grupo_nuevo) grupo = resolverGrupo(asig, datos);
    else {
      const g = previo.id_grupo && db.prepare('SELECT id_asignatura FROM Grupos WHERE id_grupo=?').get(previo.id_grupo);
      grupo = g && (g.id_asignatura || null) === (asig || null) ? previo.id_grupo : null;
    }
    db.prepare('UPDATE Evaluaciones SET titulo=?, descripcion=?, escala=?, modo_puntaje=?, tipo_actividad=?, id_asignatura=?, id_grupo=? WHERE id_evaluacion=?')
      .run(String(titulo).trim(), descripcion || '', esc, modo, tipo, asig, grupo, id);
    invalidar(id);
  }
  function eliminarEvaluacion(id) {
    db.prepare('DELETE FROM Evaluaciones WHERE id_evaluacion=?').run(id);
    invalidar(id);
  }
  function duplicarEvaluacion(id) {
    const e = obtenerEvaluacion(id);
    if (!e) throw new Error('Evaluación no encontrada');
    const nuevo = crearEvaluacion({ titulo: `${e.titulo} (copia)`, descripcion: e.descripcion, escala: e.escala, modo_puntaje: e.modo_puntaje,
      tipo_actividad: e.tipo_actividad, id_asignatura: e.id_asignatura, id_grupo: e.id_grupo });
    const { guardarPregunta } = require('./db');
    for (const p of e.preguntas) guardarPregunta(db, nuevo, { ...p, puntaje_asignado: p.puntaje_personalizado });
    return nuevo;
  }

  function validarPregunta(p, tipoActividad) {
    const encuesta = tipoActividad === 'encuesta';
    const tipos = encuesta ? ['opcion_multiple'] : ['opcion_multiple', 'verdadero_falso', 'relacion', 'ordenamiento'];
    if (!tipos.includes(p.tipo_pregunta)) throw new Error(encuesta ? 'En una encuesta las preguntas son de opción múltiple' : 'Tipo de pregunta inválido');
    if (!p.texto_pregunta || !String(p.texto_pregunta).trim()) throw new Error('El texto de la pregunta es obligatorio');
    p.tiempo_limite_segundos = Math.max(5, Math.min(600, parseInt(p.tiempo_limite_segundos, 10) || 30));
    p.puntaje_asignado = Math.max(0.1, Math.min(1000, parseFloat(p.puntaje_asignado) || 1));
    const ops = (p.opciones || []).filter(o => String(o.texto_opcion || '').trim());
    if (ops.length < 2) throw new Error('Se requieren al menos 2 opciones/elementos');
    if (encuesta) ops.forEach(o => { o.es_correcta = 0; });
    else if (['opcion_multiple', 'verdadero_falso'].includes(p.tipo_pregunta) && !ops.some(o => o.es_correcta))
      throw new Error('Marca al menos una opción correcta');
    if (p.tipo_pregunta === 'relacion' && ops.some(o => !String(o.pareja || '').trim()))
      throw new Error('Cada elemento debe tener su pareja');
    if (p.tipo_pregunta === 'ordenamiento') ops.forEach((o, i) => { o.orden_correcto = i + 1; });
    p.opciones = ops;
    return p;
  }
  function tipoDe(idEvaluacion) {
    const e = db.prepare('SELECT tipo_actividad FROM Evaluaciones WHERE id_evaluacion=?').get(idEvaluacion);
    if (!e) throw new Error('Evaluación no encontrada');
    return e.tipo_actividad;
  }
  function guardarPregunta(idEvaluacion, p, idPregunta) {
    const { guardarPregunta: g } = require('./db');
    const id = g(db, idEvaluacion, validarPregunta(p, tipoDe(idEvaluacion)), idPregunta);
    invalidar(idEvaluacion);
    return id;
  }
  // Importación masiva en formato AIKEN. Con vista_previa solo valida y devuelve lo que se importaría.
  function importarAiken(idEvaluacion, { texto, vista_previa, tiempo } = {}) {
    const tipo = tipoDe(idEvaluacion);
    if (!String(texto || '').trim()) throw new Error('Pega el texto de las preguntas en formato AIKEN');
    const t = Math.max(5, Math.min(600, parseInt(tiempo, 10) || 30));
    const { preguntas, errores } = parsearAiken(texto, { encuesta: tipo === 'encuesta', tiempo: t });
    const validas = [];
    for (const p of preguntas) {
      try { validas.push(validarPregunta({ ...p }, tipo)); }
      catch (e) { errores.push({ bloque: p.bloque, linea: 0, mensaje: e.message, texto: p.texto_pregunta.slice(0, 90) }); }
    }
    errores.sort((a, b) => a.bloque - b.bloque);
    if (!vista_previa && validas.length) {
      const { guardarPregunta: g } = require('./db');
      db.transaction(() => { for (const p of validas) g(db, idEvaluacion, p); })();
      invalidar(idEvaluacion);
    }
    return { preguntas: validas, errores, importadas: vista_previa ? 0 : validas.length };
  }
  function eliminarPregunta(idPregunta) {
    const p = db.prepare('SELECT id_evaluacion FROM Preguntas WHERE id_pregunta=?').get(idPregunta);
    db.prepare('DELETE FROM Preguntas WHERE id_pregunta=?').run(idPregunta);
    if (p) invalidar(p.id_evaluacion);
  }

  // ---------- Sesiones ----------
  function generarPin() {
    for (;;) {
      const pin = String(crypto.randomInt(100000, 999999));
      if (!q.sesionPorPin.get(pin)) return pin;
    }
  }
  // Opciones de visibilidad para el alumno y del cronómetro de la pantalla del docente.
  // Valores por omisión según el tipo de actividad (examen: el alumno solo ve SU calificación).
  function opcionesPorOmision(tipo) {
    if (tipo === 'encuesta') return { mostrar_retro: 0, mostrar_calificacion: 0, mostrar_ranking: 0, mostrar_resultados: 0, mostrar_conteo: 0 };
    if (tipo === 'practica') return { mostrar_retro: 1, mostrar_calificacion: 1, mostrar_ranking: 1, mostrar_resultados: 0, mostrar_conteo: 1 };
    return { mostrar_retro: 1, mostrar_calificacion: 1, mostrar_ranking: 0, mostrar_resultados: 0, mostrar_conteo: 0 };
  }
  function normalizarOpciones(o, tipo, base) {
    const r = { ...base };
    for (const k of ['mostrar_retro', 'mostrar_calificacion', 'mostrar_ranking', 'mostrar_resultados', 'mostrar_conteo']) {
      if (o[k] !== undefined) r[k] = o[k] && o[k] !== '0' ? 1 : 0;
    }
    if (tipo === 'encuesta') { r.mostrar_retro = 0; r.mostrar_calificacion = 0; r.mostrar_ranking = 0; }
    else r.mostrar_resultados = 0;
    if (o.cronometro !== undefined) r.cronometro = CRONOMETROS.includes(o.cronometro) ? o.cronometro : 'ninguno';
    if (o.duracion_min !== undefined) r.duracion_min = Math.max(0, Math.min(600, parseInt(o.duracion_min, 10) || 0));
    if (r.cronometro === 'restante' && !(r.duracion_min > 0)) throw new Error('Para mostrar el tiempo restante indica la duración en minutos');
    return r;
  }
  function crearSesion(datos) {
    const { id_evaluacion, nombre_sesion, modo_registro, contrarreloj, aleatorizar } = datos;
    const e = obtenerEvaluacion(id_evaluacion);
    if (!e) throw new Error('Evaluación no encontrada');
    if (!e.preguntas.length) throw new Error('La evaluación no tiene preguntas');
    const o = normalizarOpciones(datos, e.tipo_actividad, { ...opcionesPorOmision(e.tipo_actividad), cronometro: 'ninguno', duracion_min: 0 });
    // Grupo: uno existente de la asignatura o uno nuevo escrito al crear la sesión.
    let idGrupo = null, nombreGrupo = '';
    if (datos.grupo_nuevo && String(datos.grupo_nuevo).trim()) idGrupo = crearGrupo(e.id_asignatura, datos.grupo_nuevo);
    else if (datos.id_grupo || (datos.id_grupo === undefined && e.id_grupo)) {
      const g = db.prepare('SELECT * FROM Grupos WHERE id_grupo=?').get(Number(datos.id_grupo || e.id_grupo));
      if (!g) throw new Error('El grupo no existe');
      if ((g.id_asignatura || null) !== (e.id_asignatura || null)) throw new Error('Ese grupo pertenece a otra asignatura');
      idGrupo = g.id_grupo;
    }
    if (idGrupo) nombreGrupo = db.prepare('SELECT nombre FROM Grupos WHERE id_grupo=?').get(idGrupo).nombre;
    const nombre = limpiar(nombre_sesion, 120) || (nombreGrupo ? `${nombreGrupo} · ${e.titulo}` : e.titulo);
    const id = db.prepare(`INSERT INTO Sesiones (id_evaluacion, nombre_sesion, codigo_acceso, modo_registro, contrarreloj, aleatorizar,
        mostrar_retro, mostrar_calificacion, mostrar_ranking, mostrar_resultados, mostrar_conteo, cronometro, duracion_min, id_grupo)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id_evaluacion, nombre, generarPin(),
      modo_registro === 'anonimo' ? 'anonimo' : 'matriculado', contrarreloj && e.tipo_actividad !== 'encuesta' ? 1 : 0, aleatorizar === false ? 0 : 1,
      o.mostrar_retro, o.mostrar_calificacion, o.mostrar_ranking, o.mostrar_resultados, o.mostrar_conteo, o.cronometro, o.duracion_min, idGrupo).lastInsertRowid;
    return Number(id);
  }
  // El docente puede cambiar lo que ven los alumnos en cualquier momento (incluso al terminar).
  function actualizarOpciones(id, datos) {
    const s = q.sesion.get(id);
    if (!s) throw new Error('Sesión no encontrada');
    const o = normalizarOpciones(datos || {}, s.tipo_actividad, s);
    db.prepare(`UPDATE Sesiones SET mostrar_retro=?, mostrar_calificacion=?, mostrar_ranking=?, mostrar_resultados=?,
      mostrar_conteo=?, cronometro=?, duracion_min=? WHERE id_sesion=?`)
      .run(o.mostrar_retro, o.mostrar_calificacion, o.mostrar_ranking, o.mostrar_resultados, o.mostrar_conteo, o.cronometro, o.duracion_min, id);
  }
  // Sesiones activas cuyo tiempo límite ya se cumplió (se cierran automáticamente).
  function sesionesVencidas(ahora = Date.now()) {
    return db.prepare(`SELECT id_sesion FROM Sesiones WHERE estado='activa' AND duracion_min>0 AND inicio_ms IS NOT NULL
      AND inicio_ms + duracion_min*60000 <= ?`).all(ahora).map(r => r.id_sesion);
  }
  // Información de tiempo para pantallas (docente y alumnos).
  function reloj(s) {
    return { cronometro: s.cronometro, duracion_min: s.duracion_min, inicio_ms: s.inicio_ms,
      fin_ms: s.inicio_ms && s.duracion_min > 0 ? s.inicio_ms + s.duracion_min * 60000 : null, estado: s.estado };
  }
  function listarSesiones() {
    return db.prepare(`SELECT s.*, e.titulo, e.tipo_actividad, e.id_asignatura, a.nombre asignatura, g.nombre grupo,
      (SELECT COUNT(*) FROM Participantes p WHERE p.id_sesion=s.id_sesion) num_participantes
      FROM Sesiones s JOIN Evaluaciones e USING(id_evaluacion) LEFT JOIN Asignaturas a ON a.id_asignatura=e.id_asignatura
      LEFT JOIN Grupos g ON g.id_grupo=s.id_grupo
      ORDER BY id_sesion DESC`).all();
  }
  function obtenerSesion(id) { return q.sesion.get(id); }
  function sesionPorPin(pin) { return q.sesionPorPin.get(String(pin || '').trim()); }

  function iniciarSesion(id) {
    const s = q.sesion.get(id);
    if (!s) throw new Error('Sesión no encontrada');
    if (s.estado !== 'espera') throw new Error('La sesión ya fue iniciada');
    db.prepare(`UPDATE Sesiones SET estado='activa', fecha_inicio=datetime('now','localtime'), inicio_ms=? WHERE id_sesion=?`).run(Date.now(), id);
    q.log.run('sesion_iniciada', `sesion=${id}`, null);
  }
  function finalizarSesion(id) {
    const s = q.sesion.get(id);
    if (!s) throw new Error('Sesión no encontrada');
    if (s.estado === 'finalizada') return;
    const parts = db.prepare('SELECT id_participante FROM Participantes WHERE id_sesion=? AND terminado=0').all(id);
    const tx = db.transaction(() => {
      for (const p of parts) cerrarParticipante(p.id_participante);
      db.prepare(`UPDATE Sesiones SET estado='finalizada', fecha_fin=datetime('now','localtime') WHERE id_sesion=?`).run(id);
    });
    tx();
    q.log.run('sesion_finalizada', `sesion=${id}`, null);
  }
  function eliminarSesion(id) { db.prepare('DELETE FROM Sesiones WHERE id_sesion=?').run(id); }

  // ---------- Participantes ----------
  // Registro del alumno: apellido paterno, apellido materno y nombre(s) + número de control.
  // (Se acepta también "nombre" en una sola cadena por compatibilidad con clientes anteriores.)
  function ingresar({ pin, nombre, apellido_paterno, apellido_materno, nombres, matricula }) {
    const s = sesionPorPin(pin);
    if (!s) throw new Error('PIN no válido');
    if (s.estado === 'finalizada') throw new Error('La sesión ya terminó');
    let ap = limpiar(apellido_paterno, 40), am = limpiar(apellido_materno, 40), nom = limpiar(nombres, 60);
    if (!ap && !am && !nom) nom = limpiar(nombre, 80);
    nombre = [ap, am, nom].filter(Boolean).join(' ');
    matricula = limpiar(matricula, 30);
    if (s.modo_registro === 'matriculado') {
      if (apellido_paterno !== undefined && !ap) throw new Error('Escribe tu apellido paterno');
      if (!nom) throw new Error('Escribe tu nombre(s)');
      if (!matricula) throw new Error('Escribe tu número de control / matrícula');
      // Si el alumno ya se había registrado (cambió de dispositivo o borró datos) se reutiliza su registro.
      const previo = db.prepare('SELECT * FROM Participantes WHERE id_sesion=? AND matricula=?').get(s.id_sesion, matricula);
      if (previo) return { token: previo.token, id_participante: previo.id_participante, id_sesion: s.id_sesion };
    } else if (!nombre) {
      nombre = `Alumno ${crypto.randomInt(1000, 9999)}`;
    }
    const token = crypto.randomBytes(16).toString('hex');
    const id = db.prepare(`INSERT INTO Participantes (id_sesion, nombre_alumno, apellido_paterno, apellido_materno, nombres, matricula, token)
      VALUES (?,?,?,?,?,?,?)`).run(s.id_sesion, nombre, ap, am, nom || nombre, matricula || null, token).lastInsertRowid;
    return { token, id_participante: Number(id), id_sesion: s.id_sesion };
  }
  function participantePorToken(token) { return q.partPorToken.get(String(token || '')); }

  // Orden de preguntas propio de cada alumno.
  function preguntasDelParticipante(part, sesion) {
    const ps = preguntasCompletas(sesion.id_evaluacion);
    return sesion.aleatorizar ? barajar(ps, semillaDe(part.id_participante, part.token)) : ps;
  }

  // Siguiente pregunta pendiente (sin revelar respuestas correctas) o null si terminó.
  function siguientePregunta(idPart) {
    const part = q.participante.get(idPart);
    const sesion = q.sesion.get(part.id_sesion);
    if (sesion.estado !== 'activa' || part.terminado) return null;
    const contestadas = new Set(q.respuestasDe.all(idPart).map(r => r.id_pregunta));
    const lista = preguntasDelParticipante(part, sesion);
    const idx = lista.findIndex(p => !contestadas.has(p.id_pregunta));
    if (idx === -1) return null;
    const p = lista[idx];
    const clave = `${idPart}:${p.id_pregunta}`;
    if (!servidas.has(clave)) servidas.set(clave, Date.now());
    const semilla = semillaDe(part.id_participante, p.id_pregunta);
    const mezclar = arr => (sesion.aleatorizar || p.tipo_pregunta === 'ordenamiento' || p.tipo_pregunta === 'relacion') ? barajar(arr, semilla) : arr;
    const salida = {
      id_pregunta: p.id_pregunta,
      tipo_pregunta: p.tipo_pregunta,
      texto_pregunta: p.texto_pregunta,
      tiempo_limite_segundos: p.tiempo_limite_segundos,
      puntaje_asignado: Math.round(p.puntaje_asignado * 100) / 100,
      numero: idx + 1,
      total: lista.length,
      servida_en: servidas.get(clave),
      contrarreloj: !!sesion.contrarreloj,
      encuesta: sesion.tipo_actividad === 'encuesta',
    };
    if (p.tipo_pregunta === 'verdadero_falso') {
      salida.opciones = p.opciones.map(o => ({ id_opcion: o.id_opcion, texto: o.texto_opcion }));
    } else if (p.tipo_pregunta === 'opcion_multiple') {
      salida.opciones = mezclar(p.opciones.map(o => ({ id_opcion: o.id_opcion, texto: o.texto_opcion })));
    } else if (p.tipo_pregunta === 'relacion') {
      salida.izquierda = p.opciones.map(o => ({ id_opcion: o.id_opcion, texto: o.texto_opcion }));
      salida.derecha = mezclar(p.opciones.map(o => o.pareja));
    } else if (p.tipo_pregunta === 'ordenamiento') {
      // Garantiza que el orden inicial no sea ya el correcto.
      let items = barajar(p.opciones, semilla);
      if (items.every((o, i) => o.orden_correcto === i + 1) && items.length > 1) items = [...items.slice(1), items[0]];
      salida.opciones = items.map(o => ({ id_opcion: o.id_opcion, texto: o.texto_opcion }));
    }
    return salida;
  }

  function responder(idPart, idPregunta, respuesta) {
    const t0 = process.hrtime.bigint();
    const part = q.participante.get(idPart);
    if (!part) throw new Error('Participante no encontrado');
    const sesion = q.sesion.get(part.id_sesion);
    if (sesion.estado !== 'activa') throw new Error('La sesión no está activa');
    const p = preguntasCompletas(sesion.id_evaluacion).find(x => x.id_pregunta === Number(idPregunta));
    if (!p) throw new Error('Pregunta no encontrada');
    const clave = `${idPart}:${p.id_pregunta}`;
    const servida = servidas.get(clave) ?? Date.now();
    const tiempo = Date.now() - servida;
    const encuesta = sesion.tipo_actividad === 'encuesta';
    const r = encuesta ? { correcta: false, fraccion: 0, puntaje: 0 } : evaluarRespuesta(p, p.opciones, respuesta, tiempo, !!sesion.contrarreloj);
    const idOpcion = ['opcion_multiple', 'verdadero_falso'].includes(p.tipo_pregunta) && respuesta && respuesta.id_opcion
      ? Number(respuesta.id_opcion) : null;
    const info = q.insResp.run(idPart, p.id_pregunta, idOpcion, respuesta ? JSON.stringify(respuesta) : null,
      r.correcta ? 1 : 0, r.puntaje, tiempo);
    if (info.changes === 0) throw new Error('Esta pregunta ya fue respondida');
    servidas.delete(clave);
    // Si era la última pregunta, se calculan los resultados finales.
    const total = preguntasCompletas(sesion.id_evaluacion).length;
    const contestadas = q.respuestasDe.all(idPart).length;
    let final = null;
    if (contestadas >= total) final = cerrarParticipante(idPart);
    const latencia = Number(process.hrtime.bigint() - t0) / 1e6;
    q.log.run('respuesta', `part=${idPart};preg=${p.id_pregunta};ok=${r.correcta ? 1 : 0}`, latencia);
    const base = { registrada: true, tiempo_utilizado: tiempo, progreso: { contestadas, total }, final: !!final };
    // Sin retroalimentación inmediata (o en encuestas) no se revela si fue correcta ni la solución.
    if (encuesta || !sesion.mostrar_retro) return { ...base, sin_retro: true, encuesta };
    return {
      ...r,
      ...base,
      retroalimentacion: p.retroalimentacion,
      solucion: solucion(p, p.opciones),
    };
  }

  // Calcula y guarda Resultados_Finales (también para quien no terminó al cerrar la sesión).
  function cerrarParticipante(idPart) {
    const part = q.participante.get(idPart);
    const sesion = q.sesion.get(part.id_sesion);
    const preguntas = preguntasCompletas(sesion.id_evaluacion);
    const det = q.respuestasDe.all(idPart).map(d => {
      const p = preguntas.find(x => x.id_pregunta === d.id_pregunta);
      // puntaje_base: el crédito sin bono de velocidad (para la calificación sobre 10)
      let base = d.puntaje;
      if (sesion.contrarreloj && p) {
        const resp = d.respuesta_json ? JSON.parse(d.respuesta_json) : null;
        base = evaluarRespuesta(p, p.opciones, resp, Math.min(d.tiempo_utilizado, p.tiempo_limite_segundos * 1000), false).puntaje;
        if (d.puntaje === 0) base = 0; // fuera de tiempo
      }
      return { ...d, puntaje_base: base };
    });
    const res = resumenFinal(det, preguntas, sesion.escala || 10);
    db.prepare(`INSERT INTO Resultados_Finales (id_participante, id_sesion, numero_aciertos, numero_errores,
        puntuacion_obtenida, calificacion_final, tiempo_total) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(id_participante) DO UPDATE SET numero_aciertos=excluded.numero_aciertos, numero_errores=excluded.numero_errores,
        puntuacion_obtenida=excluded.puntuacion_obtenida, calificacion_final=excluded.calificacion_final,
        tiempo_total=excluded.tiempo_total, fecha_hora_participacion=datetime('now','localtime')`)
      .run(idPart, part.id_sesion, res.numero_aciertos, res.numero_errores, res.puntuacion_obtenida, res.calificacion_final, res.tiempo_total);
    db.prepare('UPDATE Participantes SET terminado=1 WHERE id_participante=?').run(idPart);
    return res;
  }

  // Resultado completo (uso interno y del docente).
  function resultadoInterno(idPart) {
    const r = db.prepare('SELECT * FROM Resultados_Finales WHERE id_participante=?').get(idPart);
    if (!r) return null;
    const rank = ranking(r.id_sesion);
    const pos = rank.findIndex(x => x.id_participante === idPart) + 1;
    const ses = q.sesion.get(r.id_sesion);
    return { ...r, escala: ses ? ses.escala : 10, posicion: pos, de: rank.length, top: rank.slice(0, 5) };
  }

  // Lo que ve el alumno al terminar: solo lo que el docente habilitó en la sesión.
  function resultadoParticipante(idPart) {
    const part = q.participante.get(idPart);
    if (!part) return null;
    const s = q.sesion.get(part.id_sesion);
    const r = db.prepare('SELECT * FROM Resultados_Finales WHERE id_participante=?').get(idPart);
    const salida = { tipo_actividad: s.tipo_actividad, escala: s.escala, terminado: !!part.terminado, sesion_finalizada: s.estado === 'finalizada' };
    if (s.mostrar_conteo) salida.conteo = conteo(s.id_sesion);
    if (s.tipo_actividad === 'encuesta') {
      if (s.mostrar_resultados) salida.resultados_encuesta = resultadosEncuesta(s.id_sesion);
      return salida;
    }
    if (!r) return salida;
    if (s.mostrar_calificacion) {
      salida.calificacion_final = r.calificacion_final;
      salida.numero_aciertos = r.numero_aciertos;
      salida.total_preguntas = preguntasCompletas(s.id_evaluacion).length;
    }
    if (s.mostrar_ranking) {
      const rank = ranking(s.id_sesion);
      salida.posicion = rank.findIndex(x => x.id_participante === idPart) + 1;
      salida.de = rank.length;
      salida.top = rank.slice(0, 5).map(x => ({ posicion: x.posicion, nombre_alumno: x.nombre_alumno,
        calificacion_final: x.calificacion_final, yo: x.id_participante === idPart }));
    }
    return salida;
  }

  function conteo(idSesion) {
    return db.prepare('SELECT COUNT(*) registrados, COALESCE(SUM(terminado),0) terminados FROM Participantes WHERE id_sesion=?').get(idSesion);
  }

  // Encuestas: cuántas personas eligieron cada opción.
  function resultadosEncuesta(idSesion) {
    const s = q.sesion.get(idSesion);
    const preguntas = preguntasCompletas(s.id_evaluacion);
    const filas = db.prepare(`SELECT d.id_pregunta, d.id_opcion_seleccionada id_opcion, COUNT(*) n FROM Respuestas_Detalle d
      JOIN Participantes p USING(id_participante) WHERE p.id_sesion=? GROUP BY d.id_pregunta, d.id_opcion_seleccionada`).all(idSesion);
    return preguntas.map((p, i) => {
      const mias = filas.filter(f => f.id_pregunta === p.id_pregunta);
      const total = mias.filter(f => f.id_opcion != null).reduce((a, f) => a + f.n, 0);
      return { numero: i + 1, id_pregunta: p.id_pregunta, texto: p.texto_pregunta, total,
        sin_respuesta: mias.filter(f => f.id_opcion == null).reduce((a, f) => a + f.n, 0),
        opciones: p.opciones.map(o => {
          const n = (mias.find(f => f.id_opcion === o.id_opcion) || {}).n || 0;
          return { id_opcion: o.id_opcion, texto: o.texto_opcion, n, pct: total ? Math.round((1000 * n) / total) / 10 : 0 };
        }) };
    });
  }

  function ranking(idSesion) {
    return db.prepare(`SELECT r.*, p.nombre_alumno, p.matricula FROM Resultados_Finales r
      JOIN Participantes p USING(id_participante) WHERE r.id_sesion=?
      ORDER BY r.puntuacion_obtenida DESC, r.tiempo_total ASC`).all(idSesion)
      .map((r, i) => ({ ...r, posicion: i + 1 }));
  }

  // Estado completo para el panel del docente.
  function panel(idSesion) {
    const s = q.sesion.get(idSesion);
    if (!s) return null;
    const preguntas = preguntasCompletas(s.id_evaluacion);
    const parts = db.prepare(`SELECT p.id_participante, p.nombre_alumno, p.apellido_paterno, p.apellido_materno, p.nombres,
        p.matricula, p.terminado, p.fecha_ingreso,
        COUNT(d.id_respuesta) contestadas, COALESCE(SUM(d.es_correcta),0) aciertos, COALESCE(SUM(d.puntaje),0) puntos,
        COALESCE(SUM(d.tiempo_utilizado),0) tiempo, r.calificacion_final
      FROM Participantes p LEFT JOIN Respuestas_Detalle d USING(id_participante)
      LEFT JOIN Resultados_Finales r USING(id_participante)
      WHERE p.id_sesion=? GROUP BY p.id_participante`).all(idSesion).sort(compararAlumnos);
    const stats = db.prepare(`SELECT d.id_pregunta, COUNT(*) n, SUM(d.es_correcta) ok, AVG(d.tiempo_utilizado) t
      FROM Respuestas_Detalle d JOIN Participantes p USING(id_participante) WHERE p.id_sesion=? GROUP BY d.id_pregunta`).all(idSesion);
    const porPreg = preguntas.map((p, i) => {
      const st = stats.find(x => x.id_pregunta === p.id_pregunta) || { n: 0, ok: 0, t: 0 };
      return { numero: i + 1, id_pregunta: p.id_pregunta, texto: p.texto_pregunta, tipo: p.tipo_pregunta,
        respuestas: st.n, aciertos: st.ok || 0, tiempo_promedio: Math.round(st.t || 0) };
    });
    const terminados = parts.filter(p => p.terminado);
    const promedio = terminados.length
      ? terminados.reduce((a, p) => a + (p.calificacion_final || 0), 0) / terminados.length : null;
    return { sesion: s, reloj: reloj(s), total_preguntas: preguntas.length, participantes: parts, por_pregunta: porPreg,
      encuesta: s.tipo_actividad === 'encuesta' ? resultadosEncuesta(idSesion) : null,
      promedio: promedio == null || s.tipo_actividad === 'encuesta' ? null : Math.round(promedio * 10) / 10 };
  }

  // Filas para los reportes CSV/XLSX: un renglón por alumno, en orden alfabético
  // (apellido paterno, apellido materno, nombre) y solo con la calificación final.
  function filasReporte(idSesion) {
    const s = q.sesion.get(idSesion);
    const parts = db.prepare(`SELECT p.*, r.calificacion_final, r.fecha_hora_participacion FROM Participantes p
      LEFT JOIN Resultados_Finales r USING(id_participante) WHERE p.id_sesion=?`).all(idSesion)
      .map(p => (p.apellido_paterno || p.apellido_materno || p.nombres ? p : { ...p, nombres: p.nombre_alumno }))
      .sort(compararAlumnos);
    return parts.map((p, i) => ({
      numero: i + 1,
      apellido_paterno: p.apellido_paterno || '',
      apellido_materno: p.apellido_materno || '',
      nombres: p.nombres || '',
      matricula: p.matricula || '',
      calificacion: s.tipo_actividad === 'encuesta' ? null : (p.calificacion_final ?? 0),
      estado: p.terminado ? 'Terminó' : 'No terminó',
      fecha_hora: p.fecha_hora_participacion || p.fecha_ingreso,
    }));
  }

  function log(evento, detalle, latencia) { q.log.run(evento, detalle, latencia ?? null); }

  return {
    listarEvaluaciones, obtenerEvaluacion, crearEvaluacion, editarEvaluacion, eliminarEvaluacion, duplicarEvaluacion,
    guardarPregunta, eliminarPregunta,
    crearSesion, listarSesiones, obtenerSesion, sesionPorPin, iniciarSesion, finalizarSesion, eliminarSesion,
    ingresar, participantePorToken, siguientePregunta, responder, cerrarParticipante, resultadoParticipante, resultadoInterno,
    ranking, panel, filasReporte, log, conteo, resultadosEncuesta, reloj, actualizarOpciones, sesionesVencidas,
    listarAsignaturas, crearAsignatura, renombrarAsignatura, eliminarAsignatura, importarAiken,
    listarGrupos, crearGrupo, renombrarGrupo, eliminarGrupo, moverEvaluacion,
  };
}

module.exports = { crearServicio };
