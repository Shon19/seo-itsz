// Exportador de reportes de resultados en CSV y XLSX.
// v1.2: lista alfabética (apellido paterno, materno, nombre) y solo la calificación final.
const ExcelJS = require('exceljs');

function columnas(escala = 10, encuesta = false) {
  const c = [
    { header: 'No.', key: 'numero', width: 6 },
    { header: 'Apellido paterno', key: 'apellido_paterno', width: 20 },
    { header: 'Apellido materno', key: 'apellido_materno', width: 20 },
    { header: 'Nombre(s)', key: 'nombres', width: 26 },
    { header: 'Número de control', key: 'matricula', width: 18 },
  ];
  if (encuesta) c.push({ header: 'Estado', key: 'estado', width: 14 });
  else c.push({ header: `Calificación (0-${escala})`, key: 'calificacion', width: 18 });
  return c;
}

const BOM = '﻿';

function aCSV(filas, escala = 10, encuesta = false) {
  const COLUMNAS = columnas(escala, encuesta);
  const esc = v => {
    const s = String(v ?? '');
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lineas = [COLUMNAS.map(c => esc(c.header)).join(',')];
  for (const f of filas) lineas.push(COLUMNAS.map(c => esc(f[c.key])).join(','));
  // BOM para que Excel abra correctamente acentos y ñ.
  return BOM + lineas.join('\r\n');
}

async function aXLSX(filas, panel, escala = 10) {
  const encuesta = !!(panel && panel.encuesta);
  const COLUMNAS = columnas(escala, encuesta);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SEO-ITSZ · Sistema de Evaluación Offline';
  const ws = wb.addWorksheet(encuesta ? 'Participantes' : 'Calificaciones');
  ws.columns = COLUMNAS;
  filas.forEach(f => ws.addRow(f));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F6690' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNAS.length } };
  if (!encuesta) ws.getColumn('calificacion').numFmt = '0.0';

  if (panel) {
    const s = panel.sesion;
    const info = wb.addWorksheet('Datos de la sesión');
    info.columns = [{ key: 'a', width: 24 }, { key: 'b', width: 50 }];
    [
      ['Asignatura', s.asignatura || 'Sin asignatura'],
      ['Grupo', s.grupo || 'Sin grupo'],
      ['Actividad', s.titulo],
      ['Tipo', { examen: 'Examen', practica: 'Práctica', encuesta: 'Encuesta' }[s.tipo_actividad] || s.tipo_actividad],
      ['Sesión', s.nombre_sesion],
      ['PIN', s.codigo_acceso],
      ['Inicio', s.fecha_inicio || ''],
      ['Fin', s.fecha_fin || ''],
      ['Alumnos registrados', panel.participantes.length],
      ...(encuesta ? [] : [[`Promedio (0-${escala})`, panel.promedio ?? '']]),
    ].forEach(([a, b]) => info.addRow({ a, b }));
    info.getColumn('a').font = { bold: true };

    if (encuesta) {
      const ws3 = wb.addWorksheet('Resultados encuesta');
      ws3.columns = [{ key: 'a', width: 60 }, { key: 'b', width: 12 }, { key: 'c', width: 12 }];
      panel.encuesta.forEach(p => {
        const r = ws3.addRow({ a: `${p.numero}. ${p.texto}`, b: 'Votos', c: '%' });
        r.font = { bold: true };
        p.opciones.forEach(o => ws3.addRow({ a: `    ${o.texto}`, b: o.n, c: o.pct }));
        ws3.addRow({});
      });
    } else {
      const ws2 = wb.addWorksheet('Por pregunta');
      ws2.columns = [
        { header: '#', key: 'numero', width: 5 },
        { header: 'Pregunta', key: 'texto', width: 60 },
        { header: 'Respuestas', key: 'respuestas', width: 12 },
        { header: '% acierto', key: 'pct', width: 10 },
        { header: 'Tiempo prom. (s)', key: 'tp', width: 15 },
      ];
      panel.por_pregunta.forEach(p => ws2.addRow({ ...p,
        pct: p.respuestas ? Math.round((100 * p.aciertos) / p.respuestas) : 0,
        tp: Math.round(p.tiempo_promedio / 100) / 10 }));
      ws2.getRow(1).font = { bold: true };
    }
  }
  return wb.xlsx.writeBuffer();
}

module.exports = { aCSV, aXLSX, columnas };
