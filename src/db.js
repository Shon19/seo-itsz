// Capa de datos: SQLite local (archivo datos/evaluacion.db).
// El modelo sigue el diagrama entidad-relación del Punto 2, con columnas
// adicionales necesarias para los tipos de pregunta y el registro de respuestas.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { abrirSqlite } = require('./sqlite');
const { carpetaDatos } = require('./recursos');

function abrir(rutaArchivo) {
  const ruta = rutaArchivo || process.env.DB_PATH || path.join(carpetaDatos(), 'evaluacion.db');
  if (ruta !== ':memory:') fs.mkdirSync(path.dirname(ruta), { recursive: true });
  const db = abrirSqlite(ruta);
  // WAL permite lecturas concurrentes mientras se escriben respuestas de 50 alumnos.
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  crearEsquema(db);
  return db;
}

function crearEsquema(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS Docentes (
    id_docente     INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario        TEXT NOT NULL UNIQUE,
    nombre         TEXT NOT NULL,
    password_hash  TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS Evaluaciones (
    id_evaluacion  INTEGER PRIMARY KEY AUTOINCREMENT,
    titulo         TEXT NOT NULL,
    descripcion    TEXT DEFAULT '',
    escala         INTEGER NOT NULL DEFAULT 10,          -- calificación sobre 10 o sobre 100
    modo_puntaje   TEXT NOT NULL DEFAULT 'personalizado', -- 'equitativo' o 'personalizado'
    fecha_creacion TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS Preguntas (
    id_pregunta            INTEGER PRIMARY KEY AUTOINCREMENT,
    id_evaluacion          INTEGER NOT NULL REFERENCES Evaluaciones(id_evaluacion) ON DELETE CASCADE,
    tipo_pregunta          TEXT NOT NULL CHECK (tipo_pregunta IN ('opcion_multiple','verdadero_falso','relacion','ordenamiento')),
    texto_pregunta         TEXT NOT NULL,
    tiempo_limite_segundos INTEGER NOT NULL DEFAULT 30,
    puntaje_asignado       REAL NOT NULL DEFAULT 1,
    retroalimentacion      TEXT DEFAULT '',
    orden                  INTEGER NOT NULL DEFAULT 0
  );

  -- opcion_multiple / verdadero_falso: es_correcta marca la(s) correcta(s)
  -- relacion: texto_opcion = elemento izquierdo, pareja = elemento derecho correcto
  -- ordenamiento: orden_correcto = posición (1..n) en la secuencia correcta
  CREATE TABLE IF NOT EXISTS Opciones (
    id_opcion      INTEGER PRIMARY KEY AUTOINCREMENT,
    id_pregunta    INTEGER NOT NULL REFERENCES Preguntas(id_pregunta) ON DELETE CASCADE,
    texto_opcion   TEXT NOT NULL,
    es_correcta    INTEGER NOT NULL DEFAULT 0,
    pareja         TEXT,
    orden_correcto INTEGER
  );

  CREATE TABLE IF NOT EXISTS Sesiones (
    id_sesion      INTEGER PRIMARY KEY AUTOINCREMENT,
    id_evaluacion  INTEGER NOT NULL REFERENCES Evaluaciones(id_evaluacion) ON DELETE CASCADE,
    nombre_sesion  TEXT NOT NULL,
    codigo_acceso  TEXT NOT NULL UNIQUE,
    estado         TEXT NOT NULL DEFAULT 'espera' CHECK (estado IN ('espera','activa','finalizada')),
    modo_registro  TEXT NOT NULL DEFAULT 'matriculado' CHECK (modo_registro IN ('anonimo','matriculado')),
    contrarreloj   INTEGER NOT NULL DEFAULT 0,
    aleatorizar    INTEGER NOT NULL DEFAULT 1,
    fecha_creacion TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    fecha_inicio   TEXT,
    fecha_fin      TEXT
  );

  CREATE TABLE IF NOT EXISTS Participantes (
    id_participante INTEGER PRIMARY KEY AUTOINCREMENT,
    id_sesion       INTEGER NOT NULL REFERENCES Sesiones(id_sesion) ON DELETE CASCADE,
    nombre_alumno   TEXT NOT NULL,
    matricula       TEXT,
    token           TEXT NOT NULL UNIQUE,
    fecha_ingreso   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    terminado       INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS Respuestas_Detalle (
    id_respuesta           INTEGER PRIMARY KEY AUTOINCREMENT,
    id_participante        INTEGER NOT NULL REFERENCES Participantes(id_participante) ON DELETE CASCADE,
    id_pregunta            INTEGER NOT NULL REFERENCES Preguntas(id_pregunta) ON DELETE CASCADE,
    id_opcion_seleccionada INTEGER REFERENCES Opciones(id_opcion) ON DELETE SET NULL,
    respuesta_json         TEXT,
    es_correcta            INTEGER NOT NULL DEFAULT 0,
    puntaje                REAL NOT NULL DEFAULT 0,
    tiempo_utilizado       INTEGER NOT NULL DEFAULT 0, -- milisegundos
    fecha_hora             TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE (id_participante, id_pregunta)
  );

  CREATE TABLE IF NOT EXISTS Resultados_Finales (
    id_resultado            INTEGER PRIMARY KEY AUTOINCREMENT,
    id_participante         INTEGER NOT NULL UNIQUE REFERENCES Participantes(id_participante) ON DELETE CASCADE,
    id_sesion               INTEGER NOT NULL REFERENCES Sesiones(id_sesion) ON DELETE CASCADE,
    numero_aciertos         INTEGER NOT NULL,
    numero_errores          INTEGER NOT NULL,
    puntuacion_obtenida     REAL NOT NULL,
    calificacion_final      REAL NOT NULL,
    tiempo_total            INTEGER NOT NULL DEFAULT 0, -- milisegundos
    fecha_hora_participacion TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS Bitacora (
    id_log     INTEGER PRIMARY KEY AUTOINCREMENT,
    fecha_hora TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    evento     TEXT NOT NULL,
    detalle    TEXT,
    latencia_ms REAL
  );

  CREATE INDEX IF NOT EXISTS ix_preg_eval ON Preguntas(id_evaluacion);
  CREATE INDEX IF NOT EXISTS ix_opc_preg ON Opciones(id_pregunta);
  CREATE INDEX IF NOT EXISTS ix_part_ses ON Participantes(id_sesion);
  CREATE INDEX IF NOT EXISTS ix_resp_part ON Respuestas_Detalle(id_participante);
  CREATE INDEX IF NOT EXISTS ix_res_ses ON Resultados_Finales(id_sesion);
  `);

  // Asignaturas (v1.2): las evaluaciones se agrupan por materia.
  db.exec(`CREATE TABLE IF NOT EXISTS Asignaturas (
    id_asignatura  INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    fecha_creacion TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )`);

  // Migraciones: agrega las columnas nuevas a bases de datos de versiones anteriores
  // (también se ejecuta en bases nuevas; ALTER TABLE solo corre si la columna no existe).
  agregarColumnas(db, 'Evaluaciones', {
    escala: 'INTEGER NOT NULL DEFAULT 10',
    modo_puntaje: "TEXT NOT NULL DEFAULT 'personalizado'",
    id_asignatura: 'INTEGER REFERENCES Asignaturas(id_asignatura) ON DELETE SET NULL',
    tipo_actividad: "TEXT NOT NULL DEFAULT 'examen'", // examen | practica | encuesta
  });
  agregarColumnas(db, 'Sesiones', {
    mostrar_retro: 'INTEGER NOT NULL DEFAULT 1',        // retroalimentación inmediata tras cada respuesta
    mostrar_calificacion: 'INTEGER NOT NULL DEFAULT 1', // el alumno ve SU calificación al terminar
    mostrar_ranking: 'INTEGER NOT NULL DEFAULT 0',      // el alumno ve la clasificación / calificaciones de otros
    mostrar_resultados: 'INTEGER NOT NULL DEFAULT 0',   // encuestas: el alumno ve los resultados generales
    mostrar_conteo: 'INTEGER NOT NULL DEFAULT 0',       // el alumno ve cuántos se registraron
    cronometro: "TEXT NOT NULL DEFAULT 'ninguno'",      // ninguno | transcurrido | restante (pantalla del docente)
    duracion_min: 'INTEGER NOT NULL DEFAULT 0',         // 0 = sin límite; si hay límite se cierra sola
    inicio_ms: 'INTEGER',
  });
  agregarColumnas(db, 'Participantes', {
    apellido_paterno: "TEXT NOT NULL DEFAULT ''",
    apellido_materno: "TEXT NOT NULL DEFAULT ''",
    nombres: "TEXT NOT NULL DEFAULT ''",
  });
  // Grupos (v1.2): una asignatura se imparte a varios grupos (5C, 7C…); cada sesión se aplica a un grupo.
  db.exec(`CREATE TABLE IF NOT EXISTS Grupos (
    id_grupo       INTEGER PRIMARY KEY AUTOINCREMENT,
    id_asignatura  INTEGER REFERENCES Asignaturas(id_asignatura) ON DELETE CASCADE,
    nombre         TEXT NOT NULL COLLATE NOCASE,
    fecha_creacion TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE (id_asignatura, nombre)
  )`);
  agregarColumnas(db, 'Sesiones', { id_grupo: 'INTEGER REFERENCES Grupos(id_grupo) ON DELETE SET NULL' });
  // Cada actividad vive en una asignatura y, opcionalmente, en la "carpeta" de un grupo.
  agregarColumnas(db, 'Evaluaciones', { id_grupo: 'INTEGER REFERENCES Grupos(id_grupo) ON DELETE SET NULL' });
  db.exec('CREATE INDEX IF NOT EXISTS ix_eval_asig ON Evaluaciones(id_asignatura)');
  db.exec('CREATE INDEX IF NOT EXISTS ix_grupo_asig ON Grupos(id_asignatura)');
  db.exec('CREATE INDEX IF NOT EXISTS ix_ses_grupo ON Sesiones(id_grupo)');

  const hayDocente = db.prepare('SELECT COUNT(*) n FROM Docentes').get().n;
  if (!hayDocente) {
    db.prepare('INSERT INTO Docentes (usuario, nombre, password_hash) VALUES (?,?,?)')
      .run('docente', 'Docente', hashPassword('docente123'));
  }
  const hayEval = db.prepare('SELECT COUNT(*) n FROM Evaluaciones').get().n;
  if (!hayEval) sembrarDemo(db);
}

function agregarColumnas(db, tabla, columnas) {
  const existentes = db.prepare(`PRAGMA table_info(${tabla})`).all().map(c => c.name);
  for (const [col, def] of Object.entries(columnas)) {
    if (!existentes.includes(col)) db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${col} ${def}`);
  }
}

function hashPassword(pw) {
  const sal = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(pw, sal, 32).toString('hex');
  return `${sal}:${h}`;
}

function verificarPassword(pw, guardado) {
  const [sal, h] = String(guardado).split(':');
  if (!sal || !h) return false;
  const calc = crypto.scryptSync(pw, sal, 32);
  return crypto.timingSafeEqual(calc, Buffer.from(h, 'hex'));
}

// Evaluación de ejemplo con los 4 tipos de pregunta.
function sembrarDemo(db) {
  const tx = db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO Asignaturas (nombre) VALUES (?)').run('Redes de computadoras');
    const idAsig = db.prepare('SELECT id_asignatura FROM Asignaturas WHERE nombre=?').get('Redes de computadoras').id_asignatura;
    const ev = db.prepare('INSERT INTO Evaluaciones (titulo, descripcion, id_asignatura) VALUES (?,?,?)')
      .run('Demostración: Fundamentos de Redes', 'Evaluación de ejemplo con los cuatro tipos de reactivo.', idAsig).lastInsertRowid;
    guardarPregunta(db, ev, {
      tipo_pregunta: 'opcion_multiple', texto_pregunta: '¿Qué dispositivo asigna direcciones IP por DHCP en la red del aula?',
      tiempo_limite_segundos: 30, puntaje_asignado: 1,
      retroalimentacion: 'El router (o punto de acceso) ejecuta el servicio DHCP.',
      opciones: [
        { texto_opcion: 'El router', es_correcta: 1 },
        { texto_opcion: 'El smartphone del alumno', es_correcta: 0 },
        { texto_opcion: 'El proyector', es_correcta: 0 },
        { texto_opcion: 'El navegador web', es_correcta: 0 },
      ],
    });
    guardarPregunta(db, ev, {
      tipo_pregunta: 'verdadero_falso', texto_pregunta: 'El sistema necesita conexión a internet para funcionar en el aula.',
      tiempo_limite_segundos: 20, puntaje_asignado: 1,
      retroalimentacion: 'Falso: toda la comunicación ocurre dentro de la red Wi-Fi local.',
      opciones: [{ texto_opcion: 'Verdadero', es_correcta: 0 }, { texto_opcion: 'Falso', es_correcta: 1 }],
    });
    guardarPregunta(db, ev, {
      tipo_pregunta: 'relacion', texto_pregunta: 'Relaciona cada protocolo con su función.',
      tiempo_limite_segundos: 60, puntaje_asignado: 2,
      retroalimentacion: 'HTTP transfiere páginas, DHCP asigna IP y WebSocket mantiene un canal bidireccional.',
      opciones: [
        { texto_opcion: 'HTTP', pareja: 'Transferir páginas web' },
        { texto_opcion: 'DHCP', pareja: 'Asignar direcciones IP' },
        { texto_opcion: 'WebSocket', pareja: 'Canal bidireccional en tiempo real' },
      ],
    });
    guardarPregunta(db, ev, {
      tipo_pregunta: 'ordenamiento', texto_pregunta: 'Ordena los pasos para que un alumno ingrese a la evaluación.',
      tiempo_limite_segundos: 60, puntaje_asignado: 2,
      retroalimentacion: 'Primero la red, luego el QR, después el registro y finalmente responder.',
      opciones: [
        { texto_opcion: 'Conectarse al Wi-Fi del aula', orden_correcto: 1 },
        { texto_opcion: 'Escanear el código QR', orden_correcto: 2 },
        { texto_opcion: 'Registrar su nombre', orden_correcto: 3 },
        { texto_opcion: 'Responder las preguntas', orden_correcto: 4 },
      ],
    });
  });
  tx();
}

// Inserta o reemplaza una pregunta con sus opciones (usado por demo y CRUD).
function guardarPregunta(db, idEvaluacion, p, idPregunta) {
  const tx = db.transaction(() => {
    let id = idPregunta;
    if (id) {
      db.prepare(`UPDATE Preguntas SET tipo_pregunta=?, texto_pregunta=?, tiempo_limite_segundos=?,
        puntaje_asignado=?, retroalimentacion=? WHERE id_pregunta=?`)
        .run(p.tipo_pregunta, p.texto_pregunta, p.tiempo_limite_segundos, p.puntaje_asignado, p.retroalimentacion || '', id);
      db.prepare('DELETE FROM Opciones WHERE id_pregunta=?').run(id);
    } else {
      const orden = db.prepare('SELECT COALESCE(MAX(orden),0)+1 o FROM Preguntas WHERE id_evaluacion=?').get(idEvaluacion).o;
      id = db.prepare(`INSERT INTO Preguntas (id_evaluacion, tipo_pregunta, texto_pregunta, tiempo_limite_segundos,
        puntaje_asignado, retroalimentacion, orden) VALUES (?,?,?,?,?,?,?)`)
        .run(idEvaluacion, p.tipo_pregunta, p.texto_pregunta, p.tiempo_limite_segundos, p.puntaje_asignado,
          p.retroalimentacion || '', orden).lastInsertRowid;
    }
    const ins = db.prepare('INSERT INTO Opciones (id_pregunta, texto_opcion, es_correcta, pareja, orden_correcto) VALUES (?,?,?,?,?)');
    for (const o of p.opciones || []) {
      ins.run(id, o.texto_opcion, o.es_correcta ? 1 : 0, o.pareja ?? null, o.orden_correcto ?? null);
    }
    return Number(id);
  });
  return tx();
}

module.exports = { abrir, hashPassword, verificarPassword, guardarPregunta };
