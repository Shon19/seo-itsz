// Módulo docente: CRUD de evaluaciones y preguntas, sesiones con QR/PIN, monitoreo en tiempo real y reportes.
(() => {
  const $ = id => document.getElementById(id);
  const VISTAS = ['vLogin', 'vEvaluaciones', 'vEditor', 'vSesiones', 'vMonitor'];
  const mostrar = v => VISTAS.forEach(x => $(x).classList.toggle('oculto', x !== v));
  const TIPOS = { opcion_multiple: 'Opción múltiple', verdadero_falso: 'Verdadero / Falso', relacion: 'Relación de elementos', ordenamiento: 'Ordenamiento' };
  const almacen = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
  };

  // Crea elementos sin usar innerHTML con datos del usuario (evita inyección de HTML).
  function h(tag, attrs = {}, ...hijos) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (v === true) el.setAttribute(k, '');
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const c of hijos.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
    return el;
  }

  const TIPOS_ACT = { examen: 'Examen', practica: 'Práctica', encuesta: 'Encuesta' };
  let token = almacen.get('doc_token');
  let filtroAsig = almacen.get('doc_filtro_asig') || '';
  let filtroGrupo = '';
  let filtroCarpeta = almacen.get('doc_filtro_carpeta') || ''; // grupo (carpeta) abierto dentro de la asignatura
  let origenMonitor = null; // id de la actividad desde la que se abrió el monitor (para regresar a ella)
  // Cualquier error no atrapado de la API se muestra (antes fallaba en silencio).
  window.addEventListener('unhandledrejection', ev => { if (token && ev.reason && ev.reason.message) avisar(ev.reason.message); });
  let cacheEvaluaciones = [];
  let cacheAsignaturas = [];
  let evalActual = null;
  let sesionActual = null;
  let socket = null;

  async function api(url, opts = {}) {
    const r = await fetch(url, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });
    const j = await r.json().catch(() => ({ ok: false, error: 'Respuesta inválida' }));
    if (r.status === 401) { salir(); throw new Error(j.error); }
    if (!j.ok) throw new Error(j.error || 'Error');
    return j;
  }
  const avisar = msg => alert(msg);

  // ---------- Sesión del docente ----------
  $('fLogin').addEventListener('submit', async e => {
    e.preventDefault();
    $('errLogin').classList.add('oculto');
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario: $('usuario').value, password: $('password').value }) }).then(x => x.json());
      if (!r.ok) throw new Error(r.error);
      token = r.token; almacen.set('doc_token', token); almacen.set('doc_nombre', r.nombre);
      entrar();
      if (r.password_inicial) setTimeout(() => cambiarPassword(true), 300);
    } catch (err) { $('errLogin').textContent = err.message; $('errLogin').classList.remove('oculto'); }
  });

  function entrar() {
    ['tabs', 'btnSalir', 'btnPass'].forEach(x => $(x).classList.remove('oculto'));
    $('dNombre').textContent = almacen.get('doc_nombre') || '';
    irA('evaluaciones');
  }
  function salir() {
    token = null; almacen.set('doc_token', null);
    if (socket) socket.disconnect();
    ['tabs', 'btnSalir', 'btnPass'].forEach(x => $(x).classList.add('oculto'));
    $('dNombre').textContent = '';
    mostrar('vLogin');
  }
  $('btnSalir').onclick = salir;
  $('btnPass').onclick = () => cambiarPassword(false);

  function cambiarPassword(inicial) {
    const actual = h('input', { type: 'password', value: inicial ? 'docente123' : '' });
    const nueva = h('input', { type: 'password' });
    const err = h('div', { class: 'aviso error oculto' });
    abrirModal(
      h('h2', {}, 'Cambiar contraseña'),
      inicial ? h('div', { class: 'aviso info' }, 'Estás usando la contraseña inicial. Te recomendamos cambiarla.') : null,
      h('label', {}, 'Contraseña actual'), actual,
      h('label', {}, 'Nueva contraseña (mínimo 6 caracteres)'), nueva, err,
      h('div', { class: 'fila', style: 'margin-top:16px;justify-content:flex-end' },
        h('button', { class: 'btn sec', onclick: cerrarModal }, inicial ? 'Más tarde' : 'Cancelar'),
        h('button', { class: 'btn', onclick: async () => {
          try { await api('/api/docente/password', { method: 'POST', body: JSON.stringify({ actual: actual.value, nueva: nueva.value }) }); cerrarModal(); avisar('Contraseña actualizada'); }
          catch (e) { err.textContent = e.message; err.classList.remove('oculto'); }
        } }, 'Guardar')));
  }

  // ---------- Navegación ----------
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => irA(b.dataset.tab));
  function irA(tab) {
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('activo', b.dataset.tab === tab));
    if (socket) { socket.disconnect(); socket = null; }
    if (tab === 'evaluaciones') cargarEvaluaciones();
    else cargarSesiones();
  }

  // ---------- Evaluaciones (agrupadas por asignatura, con búsqueda) ----------
  async function cargarEvaluaciones() {
    const [r1, r2] = await Promise.all([api('/api/docente/evaluaciones'), api('/api/docente/asignaturas')]);
    cacheEvaluaciones = r1.evaluaciones; cacheAsignaturas = r2.asignaturas;
    if (filtroAsig && filtroAsig !== 'sin' && !cacheAsignaturas.some(a => String(a.id_asignatura) === filtroAsig)) filtroAsig = '';
    pintarEvaluaciones();
    mostrar('vEvaluaciones');
  }
  const sinAcentos = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function pintarEvaluaciones() {
    const texto = sinAcentos($('fBuscar').value.trim());
    const tipo = $('fTipo').value;
    // Los números de cada asignatura respetan el tipo y la búsqueda (lo que verías al elegirla).
    const visibles = cacheEvaluaciones.filter(e => (!tipo || e.tipo_actividad === tipo)
      && (!texto || sinAcentos(`${e.titulo} ${e.descripcion} ${e.asignatura || ''} ${e.grupo || ''}`).includes(texto)));
    const chips = $('fAsignaturas'); chips.innerHTML = '';
    pintarChipsAsignatura(chips, visibles, pintarEvaluaciones, true);
    let lista = visibles.filter(e => coincideAsig(e));

    // Carpetas de grupo: solo cuando hay una asignatura elegida.
    const asig = cacheAsignaturas.find(a => String(a.id_asignatura) === filtroAsig);
    if (!asig || (filtroCarpeta && !asig.grupos.some(g => String(g.id_grupo) === filtroCarpeta))) elegirCarpeta('');
    const ruta = $('ruta'), carpetas = $('carpetas'), titulo = $('tituloLista');
    ruta.innerHTML = ''; carpetas.innerHTML = '';
    ruta.classList.toggle('oculto', !asig); carpetas.classList.add('oculto'); titulo.classList.add('oculto');
    if (asig) {
      const grupoAbierto = asig.grupos.find(g => String(g.id_grupo) === filtroCarpeta);
      ruta.append(h('span', {}, '📚'),
        grupoAbierto ? h('button', { type: 'button', onclick: () => { elegirCarpeta(''); pintarEvaluaciones(); } }, asig.nombre) : h('b', {}, asig.nombre));
      if (grupoAbierto) ruta.append(h('span', { class: 'sep' }, '›'), h('b', {}, `📁 ${grupoAbierto.nombre}`),
        h('button', { type: 'button', style: 'margin-left:auto', onclick: () => { elegirCarpeta(''); pintarEvaluaciones(); } }, '← Volver a la asignatura'));
      if (texto) {
        // Al buscar se muestran resultados de todas las carpetas de la asignatura.
      } else if (grupoAbierto) {
        lista = lista.filter(e => e.id_grupo === grupoAbierto.id_grupo);
      } else {
        carpetas.classList.remove('oculto');
        asig.grupos.forEach(g => {
          const n = lista.filter(e => e.id_grupo === g.id_grupo).length;
          const c = h('button', { class: 'carpeta', type: 'button', title: `Abrir el grupo ${g.nombre}`,
            onclick: () => { elegirCarpeta(g.id_grupo); pintarEvaluaciones(); } },
            h('span', { class: 'ico' }, '📁'), h('b', {}, g.nombre), h('small', {}, `${n} actividad${n === 1 ? '' : 'es'}`));
          // Soltar una actividad arrastrada sobre la carpeta la mueve a ese grupo.
          c.addEventListener('dragover', ev => { ev.preventDefault(); c.classList.add('soltar'); });
          c.addEventListener('dragleave', () => c.classList.remove('soltar'));
          c.addEventListener('drop', async ev => {
            ev.preventDefault(); c.classList.remove('soltar');
            const id = Number(ev.dataTransfer.getData('text/plain'));
            if (id) { await api(`/api/docente/evaluaciones/${id}/mover`, { method: 'PUT', body: JSON.stringify({ id_asignatura: asig.id_asignatura, id_grupo: g.id_grupo }) }); cargarEvaluaciones(); }
          });
          carpetas.append(c);
        });
        carpetas.append(h('button', { class: 'carpeta nueva', type: 'button', onclick: () => nuevoGrupo(asig, id => { elegirCarpeta(id); cargarEvaluaciones(); }) },
          h('span', { class: 'ico' }, '＋'), h('b', {}, 'Nuevo grupo'), h('small', {}, 'ej. 5C, 7C')));
        lista = lista.filter(e => !e.id_grupo);
        titulo.textContent = asig.grupos.length ? 'Actividades sin grupo' : 'Actividades';
        titulo.classList.remove('oculto');
      }
    }

    const tb = $('tEvaluaciones'); tb.innerHTML = '';
    if (!lista.length) {
      const filtros = [];
      if (tipo) filtros.push(`tipo "${$('fTipo').selectedOptions[0].textContent}"`);
      if (texto) filtros.push(`búsqueda "${$('fBuscar').value.trim()}"`);
      tb.append(h('tr', {}, h('td', { colspan: 6, class: 'tenue' },
        !cacheEvaluaciones.length ? 'Aún no hay actividades. Crea la primera con "+ Nueva".'
          : filtros.length ? ['No hay actividades con el filtro de ', filtros.join(' y '), '. ',
            h('button', { class: 'btn chico sec', type: 'button', onclick: () => { $('fTipo').value = ''; $('fBuscar').value = ''; pintarEvaluaciones(); } }, 'Quitar filtros')]
          : filtroCarpeta ? 'Este grupo todavía no tiene actividades. Crea una con "+ Nueva" o usa "Mover" en otra actividad.'
          : asig && asig.grupos.length ? 'No hay actividades sin grupo. Abre una carpeta para ver las de cada grupo.'
          : 'Esta asignatura todavía no tiene actividades. Crea una con "+ Nueva".')));
    }
    lista.forEach(e => {
      const vista = h('tr', { class: 'oculto' }, h('td', { colspan: 6 }));
      let abierta = false;
      const btnVer = h('button', { class: 'btn chico sec', type: 'button', onclick: async () => {
        abierta = !abierta;
        vista.classList.toggle('oculto', !abierta);
        btnVer.textContent = abierta ? '▾ Preguntas' : '▸ Preguntas';
        if (abierta && !vista.dataset.cargada) {
          const { evaluacion } = await api(`/api/docente/evaluaciones/${e.id_evaluacion}`);
          vista.firstChild.append(evaluacion.preguntas.length
            ? h('ol', { class: 'preg-preview' }, evaluacion.preguntas.map(p => h('li', {}, p.texto_pregunta,
              h('span', { class: 'tenue', style: 'font-size:.82rem' }, ` — ${TIPOS[p.tipo_pregunta]}`))))
            : h('p', { class: 'tenue', style: 'margin:4px 0' }, 'Sin preguntas todavía.'));
          vista.dataset.cargada = '1';
        }
      } }, '▸ Preguntas');
      const fila = h('tr', { class: 'arrastrable', draggable: 'true', title: 'Puedes arrastrarla a una carpeta de grupo' },
        h('td', {}, h('a', { href: '#', style: 'color:inherit;text-decoration:none', onclick: ev => { ev.preventDefault(); abrirEditor(e.id_evaluacion); } }, h('b', {}, e.titulo)),
          h('div', { class: 'tenue', style: 'font-size:.85rem' }, [e.asignatura || 'Sin asignatura', e.grupo ? `📁 ${e.grupo}` : '', e.descripcion].filter(Boolean).join(' · '))),
        h('td', {}, h('span', { class: `chip tipo-${e.tipo_actividad}` }, TIPOS_ACT[e.tipo_actividad] || e.tipo_actividad)),
        h('td', {}, e.num_preguntas),
        h('td', {}, e.tipo_actividad === 'encuesta' ? h('span', { class: 'tenue' }, 'Sin calificación')
          : [`0–${e.escala} · ${MODOS[e.modo_puntaje] || ''}`, e.modo_puntaje === 'personalizado' ? h('div', { class: 'tenue', style: 'font-size:.85rem' }, `Suma: ${fmtPts(e.puntaje_total)} pts`) : null]),
        h('td', {}, e.fecha_creacion.slice(0, 10)),
        h('td', { style: 'white-space:nowrap' },
          h('button', { class: 'btn chico', onclick: () => abrirEditor(e.id_evaluacion) }, 'Abrir'), ' ',
          btnVer, ' ',
          h('button', { class: 'btn chico sec', onclick: () => moverActividad(e) }, 'Mover'), ' ',
          h('button', { class: 'btn chico sec', onclick: async () => { await api(`/api/docente/evaluaciones/${e.id_evaluacion}/duplicar`, { method: 'POST' }); cargarEvaluaciones(); } }, 'Duplicar'), ' ',
          h('button', { class: 'btn chico sec', onclick: async () => {
            if (!confirm(`¿Eliminar "${e.titulo}" junto con sus sesiones y resultados?`)) return;
            await api(`/api/docente/evaluaciones/${e.id_evaluacion}`, { method: 'DELETE' }); cargarEvaluaciones();
          } }, 'Eliminar')));
      fila.addEventListener('dragstart', ev => { ev.dataTransfer.setData('text/plain', String(e.id_evaluacion)); });
      tb.append(fila, vista);
    });
  }

  function nuevoGrupo(asig, despues) {
    const nombre = h('input', { type: 'text', maxlength: 40, placeholder: 'Ej. 7C' });
    const err = h('div', { class: 'aviso error oculto' });
    const guardar = async () => {
      try { const r = await api(`/api/docente/asignaturas/${asig.id_asignatura}/grupos`, { method: 'POST', body: JSON.stringify({ nombre: nombre.value }) }); cerrarModal(); despues && despues(r.id); }
      catch (e) { err.textContent = e.message; err.classList.remove('oculto'); }
    };
    nombre.addEventListener('keydown', e => { if (e.key === 'Enter') guardar(); });
    abrirModal(h('h2', {}, `Nuevo grupo en ${asig.nombre}`), h('label', {}, 'Nombre del grupo'), nombre, err,
      h('div', { class: 'fila', style: 'margin-top:16px;justify-content:flex-end' },
        h('button', { class: 'btn sec', onclick: cerrarModal }, 'Cancelar'), h('button', { class: 'btn', onclick: guardar }, 'Crear grupo')));
    nombre.focus();
  }

  // Selector de asignatura + grupo (se usa al crear/editar y al mover una actividad).
  function selectorUbicacion(asignaturas, idAsig, idGrupo) {
    const asig = h('select', {},
      h('option', { value: '' }, '— Sin asignatura —'),
      asignaturas.map(a => h('option', { value: a.id_asignatura, selected: a.id_asignatura === idAsig }, a.nombre)),
      h('option', { value: '__nueva' }, '+ Crear nueva asignatura…'));
    const asigNueva = h('input', { type: 'text', maxlength: 80, placeholder: 'Nombre de la nueva asignatura', class: 'oculto', style: 'margin-top:8px' });
    const grupo = h('select');
    const grupoNuevo = h('input', { type: 'text', maxlength: 40, placeholder: 'Nombre del grupo (ej. 7C)', class: 'oculto', style: 'margin-top:8px' });
    const pintarGrupos = () => {
      const a = asignaturas.find(x => String(x.id_asignatura) === asig.value);
      grupo.innerHTML = '';
      grupo.append(h('option', { value: '' }, '— Sin grupo —'),
        ...((a && a.grupos) || []).map(g => h('option', { value: g.id_grupo, selected: g.id_grupo === idGrupo }, `📁 ${g.nombre}`)),
        h('option', { value: '__nuevo' }, '+ Nuevo grupo…'));
      grupoNuevo.classList.add('oculto');
    };
    asig.onchange = () => { asigNueva.classList.toggle('oculto', asig.value !== '__nueva'); idGrupo = null; pintarGrupos(); };
    grupo.onchange = () => { grupoNuevo.classList.toggle('oculto', grupo.value !== '__nuevo'); if (grupo.value === '__nuevo') grupoNuevo.focus(); };
    pintarGrupos();
    return {
      els: [h('label', {}, 'Asignatura'), asig, asigNueva, h('label', {}, 'Grupo (carpeta)'), grupo, grupoNuevo],
      valores() {
        const nueva = asig.value === '__nueva';
        if (nueva && !asigNueva.value.trim()) throw new Error('Escribe el nombre de la nueva asignatura');
        if (grupo.value === '__nuevo' && !grupoNuevo.value.trim()) throw new Error('Escribe el nombre del grupo');
        return { id_asignatura: nueva || !asig.value ? null : Number(asig.value), asignatura_nueva: nueva ? asigNueva.value : '',
          id_grupo: grupo.value && grupo.value !== '__nuevo' ? Number(grupo.value) : null, grupo_nuevo: grupo.value === '__nuevo' ? grupoNuevo.value : '' };
      },
    };
  }

  async function moverActividad(e) {
    const { asignaturas } = await api('/api/docente/asignaturas');
    const ub = selectorUbicacion(asignaturas, e.id_asignatura, e.id_grupo);
    const err = h('div', { class: 'aviso error oculto' });
    abrirModal(h('h2', {}, 'Mover actividad'),
      h('p', { class: 'tenue', style: 'margin-top:0' }, `"${e.titulo}" (${TIPOS_ACT[e.tipo_actividad]}). Sus preguntas, sesiones y resultados se mueven con ella.`),
      ub.els, err,
      h('div', { class: 'fila', style: 'margin-top:16px;justify-content:flex-end' },
        h('button', { class: 'btn sec', onclick: cerrarModal }, 'Cancelar'),
        h('button', { class: 'btn', onclick: async () => {
          try {
            const v = ub.valores();
            await api(`/api/docente/evaluaciones/${e.id_evaluacion}/mover`, { method: 'PUT', body: JSON.stringify(v) });
            cerrarModal(); cargarEvaluaciones();
          } catch (x) { err.textContent = x.message; err.classList.remove('oculto'); }
        } }, 'Mover')));
  }

  const coincideAsig = e => !filtroAsig || (filtroAsig === 'sin' ? !e.id_asignatura : String(e.id_asignatura) === filtroAsig);
  function elegirAsignatura(valor) {
    const nuevo = valor ? String(valor) : '';
    if (nuevo !== filtroAsig) elegirCarpeta('');
    filtroAsig = nuevo; almacen.set('doc_filtro_asig', filtroAsig || null);
  }
  function elegirCarpeta(valor) { filtroCarpeta = valor ? String(valor) : ''; almacen.set('doc_filtro_carpeta', filtroCarpeta || null); }
  // Fila de botones por asignatura (se usa en Actividades y en Sesiones; el filtro es el mismo).
  function pintarChipsAsignatura(cont, elementos, repintar, conNueva) {
    const chip = (valor, texto, n) => h('button', { class: 'chip-btn' + (filtroAsig === valor ? ' activo' : ''), type: 'button',
      onclick: () => { elegirAsignatura(valor); repintar(); } }, texto, h('small', {}, n));
    cont.append(chip('', 'Todas', elementos.length));
    cacheAsignaturas.forEach(a => cont.append(chip(String(a.id_asignatura), a.nombre, elementos.filter(e => e.id_asignatura === a.id_asignatura).length)));
    const sinAsig = elementos.filter(e => !e.id_asignatura).length;
    if (sinAsig || filtroAsig === 'sin') cont.append(chip('sin', 'Sin asignatura', sinAsig));
    if (conNueva) cont.append(h('button', { class: 'chip-btn nuevo', type: 'button', onclick: () => nuevaAsignatura(id => { elegirAsignatura(id); cargarEvaluaciones(); }) }, '+ Asignatura'));
  }
  $('fBuscar').addEventListener('input', pintarEvaluaciones);
  $('fTipo').addEventListener('change', pintarEvaluaciones);

  function nuevaAsignatura(despues) {
    const nombre = h('input', { type: 'text', maxlength: 80, placeholder: 'Ej. Redes de computadoras' });
    const err = h('div', { class: 'aviso error oculto' });
    const guardar = async () => {
      try { const r = await api('/api/docente/asignaturas', { method: 'POST', body: JSON.stringify({ nombre: nombre.value }) }); cerrarModal(); despues && despues(r.id); }
      catch (e) { err.textContent = e.message; err.classList.remove('oculto'); }
    };
    nombre.addEventListener('keydown', e => { if (e.key === 'Enter') guardar(); });
    abrirModal(h('h2', {}, 'Nueva asignatura'), h('label', {}, 'Nombre'), nombre, err,
      h('div', { class: 'fila', style: 'margin-top:16px;justify-content:flex-end' },
        h('button', { class: 'btn sec', onclick: cerrarModal }, 'Cancelar'), h('button', { class: 'btn', onclick: guardar }, 'Crear')));
    nombre.focus();
  }

  $('btnAsignaturas').onclick = administrarAsignaturas;
  async function administrarAsignaturas() {
    const { asignaturas } = await api('/api/docente/asignaturas');
    const lista = h('div');
    if (!asignaturas.length) lista.append(h('p', { class: 'tenue' }, 'Todavía no hay asignaturas.'));
    asignaturas.forEach(a => {
      const inp = h('input', { type: 'text', value: a.nombre, maxlength: 80 });
      const nuevoG = h('input', { type: 'text', maxlength: 40, placeholder: 'Nuevo grupo (ej. 7C)', style: 'max-width:180px;padding:8px 10px' });
      const agregarG = async () => {
        try { await api(`/api/docente/asignaturas/${a.id_asignatura}/grupos`, { method: 'POST', body: JSON.stringify({ nombre: nuevoG.value }) }); administrarAsignaturas(); } catch (e) { avisar(e.message); }
      };
      nuevoG.addEventListener('keydown', e => { if (e.key === 'Enter') agregarG(); });
      lista.append(h('div', { class: 'tarjeta', style: 'padding:12px 14px;margin:0 0 10px;box-shadow:none;border:1px solid var(--borde)' },
        h('div', { class: 'op-editor', style: 'margin:0' }, inp, h('small', { class: 'tenue', style: 'white-space:nowrap' }, `${a.num_evaluaciones} act.`),
          h('button', { class: 'btn chico sec', type: 'button', onclick: async () => {
            try { await api(`/api/docente/asignaturas/${a.id_asignatura}`, { method: 'PUT', body: JSON.stringify({ nombre: inp.value }) }); administrarAsignaturas(); } catch (e) { avisar(e.message); }
          } }, 'Guardar'),
          h('button', { class: 'x', type: 'button', title: 'Eliminar asignatura', onclick: async () => {
            if (!confirm(`¿Eliminar la asignatura "${a.nombre}"? Sus actividades y sesiones NO se borran: quedan "Sin asignatura" / "sin grupo".`)) return;
            await api(`/api/docente/asignaturas/${a.id_asignatura}`, { method: 'DELETE' }); administrarAsignaturas();
          } }, '✕')),
        h('div', { class: 'fila', style: 'margin-top:8px;gap:6px' },
          h('span', { class: 'tenue', style: 'font-size:.88rem' }, 'Grupos:'),
          a.grupos.length ? a.grupos.map(g => h('span', { class: 'chip', style: 'display:inline-flex;gap:6px;align-items:center' }, g.nombre,
            h('button', { type: 'button', title: 'Quitar grupo', style: 'border:0;background:none;cursor:pointer;color:inherit;padding:0', onclick: async () => {
              if (!confirm(`¿Quitar el grupo ${g.nombre}? Sus sesiones se conservan.`)) return;
              await api(`/api/docente/grupos/${g.id_grupo}`, { method: 'DELETE' }); administrarAsignaturas();
            } }, '✕'))) : h('span', { class: 'tenue', style: 'font-size:.88rem' }, 'ninguno'),
          nuevoG, h('button', { class: 'btn chico', type: 'button', onclick: agregarG }, '+ Grupo'))));
    });
    abrirModal(h('h2', {}, 'Asignaturas y grupos'),
      h('p', { class: 'tenue', style: 'margin-top:0;font-size:.9rem' }, 'Cada asignatura puede tener varios grupos (5C, 7C…). Al crear una sesión eliges a qué grupo se aplica.'),
      lista,
      h('div', { class: 'fila', style: 'margin-top:16px;justify-content:flex-end' },
        h('button', { class: 'btn sec', onclick: () => nuevaAsignatura(() => administrarAsignaturas()) }, '+ Nueva asignatura'),
        h('button', { class: 'btn', onclick: () => { cerrarModal(); if ($('vSesiones').classList.contains('oculto')) cargarEvaluaciones(); else cargarSesiones(); } }, 'Listo')));
    $('modalCuerpo').classList.add('ancho');
  }


  $('btnNuevaEval').onclick = () => formEvaluacion(null);
  $('btnEditarEval').onclick = () => formEvaluacion(evalActual);
  $('btnVolverEval').onclick = () => cargarEvaluaciones();
  $('btnSesionDesdeEval').onclick = () => formSesion(evalActual.id_evaluacion);

  async function formEvaluacion(ev) {
    const { asignaturas } = await api('/api/docente/asignaturas');
    const titulo = h('input', { type: 'text', value: ev ? ev.titulo : '', maxlength: 120 });
    const desc = h('textarea', {}, ev ? ev.descripcion : '');
    // Asignatura: elegir una existente o crear una nueva aquí mismo.
    // Al crear dentro de una carpeta, la actividad queda en esa asignatura y grupo.
    const asigPre = ev ? ev.id_asignatura : (filtroAsig && filtroAsig !== 'sin' ? Number(filtroAsig) : null);
    const grupoPre = ev ? ev.id_grupo : (filtroCarpeta ? Number(filtroCarpeta) : null);
    const ub = selectorUbicacion(asignaturas, asigPre, grupoPre);

    // Tipo de actividad
    let tipoSel = ev ? ev.tipo_actividad : 'examen';
    const tiposInfo = {
      examen: 'Con calificación. Por omisión el alumno solo ve SU calificación.',
      practica: 'Repaso con calificación y clasificación visible para el grupo.',
      encuesta: 'Sin respuestas correctas ni calificación. Solo opiniones.',
    };
    const cajaTipos = h('div', { class: 'tarjetas-tipo' });
    const zonaCalif = h('div');
    const pintarTipos = () => {
      cajaTipos.innerHTML = '';
      Object.entries(TIPOS_ACT).forEach(([k, v]) => cajaTipos.append(h('label', { class: 'tarjeta-tipo' + (tipoSel === k ? ' sel' : '') },
        h('input', { type: 'radio', name: 'tipoAct', value: k, checked: tipoSel === k, onchange: () => { tipoSel = k; pintarTipos(); } }),
        h('b', {}, v), h('span', {}, tiposInfo[k]))));
      zonaCalif.classList.toggle('oculto', tipoSel === 'encuesta');
    };
    pintarTipos();

    const escala = h('select', {},
      h('option', { value: 10, selected: !ev || ev.escala !== 100 }, 'Sobre 10 (0 – 10)'),
      h('option', { value: 100, selected: !!ev && ev.escala === 100 }, 'Sobre 100 (0 – 100)'));
    const modoActual = ev ? ev.modo_puntaje : 'equitativo';
    const opcionModo = (valor, titulo, texto) => h('label', { class: 'opcion-modo', style: 'display:flex;gap:10px;align-items:flex-start;font-weight:400;border:1.5px solid var(--borde);border-radius:10px;padding:10px 12px;margin:6px 0;cursor:pointer' },
      h('input', { type: 'radio', name: 'modo', value: valor, checked: modoActual === valor, style: 'margin-top:4px;width:18px;height:18px' }),
      h('span', {}, h('b', {}, titulo), h('br'), h('span', { class: 'tenue', style: 'font-size:.9rem' }, texto)));
    zonaCalif.append(
      h('label', {}, 'Escala de calificación'), escala,
      h('label', {}, 'Valor de las preguntas'),
      opcionModo('equitativo', 'Equitativo (automático)', 'Todas las preguntas valen lo mismo: escala ÷ número de preguntas. Ej. 3 preguntas sobre 100 = 33.33 pts cada una. No tienes que escribir puntos.'),
      opcionModo('personalizado', 'Peso personalizado', 'Tú escribes cuánto vale cada pregunta. Verás la suma en vivo; si no coincide con la escala, la calificación se ajusta proporcionalmente.'),
      ev ? h('p', { class: 'tenue', style: 'font-size:.85rem' }, 'Cambiar la escala o el modo no modifica las calificaciones de sesiones ya cerradas.') : null);
    const err = h('div', { class: 'aviso error oculto' });
    abrirModal(h('h2', {}, ev ? 'Editar datos' : 'Nueva actividad'),
      h('label', {}, 'Tipo de actividad'), cajaTipos,
      ub.els,
      h('label', {}, 'Título'), titulo, h('label', {}, 'Descripción (opcional)'), desc,
      zonaCalif,
      err,
      h('div', { class: 'fila', style: 'margin-top:16px;justify-content:flex-end' },
        h('button', { class: 'btn sec', onclick: cerrarModal }, 'Cancelar'),
        h('button', { class: 'btn', onclick: async () => {
          try {
            const modo = (document.querySelector('#modalCuerpo input[name=modo]:checked') || {}).value || 'equitativo';
            const body = JSON.stringify({ titulo: titulo.value, descripcion: desc.value, escala: Number(escala.value), modo_puntaje: modo,
              tipo_actividad: tipoSel, ...ub.valores() });
            if (ev) { await api(`/api/docente/evaluaciones/${ev.id_evaluacion}`, { method: 'PUT', body }); cerrarModal(); abrirEditor(ev.id_evaluacion); }
            else { const r = await api('/api/docente/evaluaciones', { method: 'POST', body }); cerrarModal(); abrirEditor(r.id); }
          } catch (e) { err.textContent = e.message; err.classList.remove('oculto'); }
        } }, 'Guardar')));
    titulo.focus();
  }

  const fmtPts = n => (Math.round(n * 100) / 100).toString();
  const MODOS = { equitativo: 'Equitativo', personalizado: 'Personalizado' };

  // Indicador de puntaje: "Suma actual: 11 / 100 pts" (personalizado) o el valor automático (equitativo).
  function indicadorPuntaje(ev, sumaOverride) {
    const n = ev.preguntas.length;
    if (ev.modo_puntaje === 'equitativo') {
      return h('div', { class: 'aviso info', style: 'margin:10px 0' },
        h('b', {}, `Escala 0–${ev.escala} · Puntaje equitativo. `),
        n ? `Cada una de las ${n} preguntas vale ${fmtPts(ev.escala / n)} pts (${ev.escala} ÷ ${n}).` : 'Agrega preguntas y el valor se reparte solo.');
    }
    const suma = sumaOverride != null ? sumaOverride : ev.preguntas.reduce((a, p) => a + (p.puntaje_personalizado ?? p.puntaje_asignado), 0);
    const exacto = Math.abs(suma - ev.escala) < 0.005;
    const pct = Math.min(100, (100 * suma) / ev.escala);
    return h('div', { class: 'aviso ' + (exacto ? 'ok' : 'info'), style: 'margin:10px 0' },
      h('div', { class: 'fila', style: 'flex-wrap:nowrap' },
        h('b', { class: 'crece' }, `Escala 0–${ev.escala} · Suma actual: ${fmtPts(suma)} / ${ev.escala} pts`),
        exacto ? h('span', {}, '✓') : null),
      h('div', { class: 'barra-prog', style: 'margin:8px 0 6px;height:10px' },
        h('div', { style: `width:${pct}%;background:${exacto ? 'var(--verde)' : suma > ev.escala ? 'var(--rojo)' : 'var(--ambar)'}` })),
      exacto ? h('span', { style: 'font-size:.88rem' }, 'Los puntos coinciden con la escala.')
        : h('span', { style: 'font-size:.88rem' }, `${suma > ev.escala ? 'Se pasa' : 'Faltan'} ${fmtPts(Math.abs(ev.escala - suma))} pts. No hay problema: la calificación se calcula proporcionalmente (puntos obtenidos ÷ ${fmtPts(suma || 1)} × ${ev.escala}).`));
  }

  async function abrirEditor(id) {
    const { evaluacion } = await api(`/api/docente/evaluaciones/${id}`);
    evalActual = evaluacion;
    $('edTitulo').textContent = evaluacion.titulo;
    const enc = evaluacion.tipo_actividad === 'encuesta';
    $('edSub').textContent = `${TIPOS_ACT[evaluacion.tipo_actividad]} · ${evaluacion.asignatura || 'Sin asignatura'}${evaluacion.grupo ? ' · 📁 ' + evaluacion.grupo : ''}`;
    const res = $('edResumen'); res.innerHTML = '';
    res.append(enc ? h('div', { class: 'aviso info', style: 'margin:10px 0' }, 'Encuesta: las preguntas no tienen respuesta correcta ni calificación.') : indicadorPuntaje(evaluacion));
    const ul = $('edPreguntas'); ul.innerHTML = '';
    if (!evaluacion.preguntas.length) ul.append(h('li', { class: 'tenue' }, 'Sin preguntas todavía.'));
    evaluacion.preguntas.forEach((p, i) => ul.append(h('li', {},
      h('span', { class: 'n' }, i + 1),
      h('div', { class: 'cuerpo' },
        h('div', {}, h('b', {}, p.texto_pregunta)),
        h('div', { class: 'tenue', style: 'font-size:.88rem' }, enc ? `${p.tiempo_limite_segundos} s · ${p.opciones.length} opciones`
          : `${TIPOS[p.tipo_pregunta]} · ${p.tiempo_limite_segundos} s · ${fmtPts(p.puntaje_asignado)} pts · ${p.opciones.length} elementos`)),
      h('button', { class: 'btn chico sec', onclick: () => formPregunta(p) }, 'Editar'),
      h('button', { class: 'btn chico sec', onclick: async () => {
        if (!confirm('¿Eliminar esta pregunta?')) return;
        await api(`/api/docente/preguntas/${p.id_pregunta}`, { method: 'DELETE' }); abrirEditor(id);
      } }, 'Eliminar'))));
    pintarSesionesDeActividad(id);
    mostrar('vEditor');
  }
  $('btnNuevaPreg').onclick = () => formPregunta(null);
  $('btnImportar').onclick = () => formImportar();

  // Importación de preguntas pegando texto en formato AIKEN (con vista previa y errores por bloque).
  function formImportar() {
    const ev = evalActual;
    const enc = ev.tipo_actividad === 'encuesta';
    const area = h('textarea', { class: 'aiken-area', spellcheck: 'false', placeholder: enc
      ? '¿Qué tan claro fue el tema?\nA. Muy claro\nB. Claro\nC. Poco claro\n\n¿Siguiente pregunta?\nA. …\nB. …'
      : '¿Qué protocolo asigna IP automáticamente?\nA. HTTP\nB. DHCP\nC. FTP\nANSWER: B\n\n¿Siguiente pregunta?\nA. …\nB. …\nANSWER: A' });
    const tiempo = h('input', { type: 'number', min: 5, max: 600, value: 30, style: 'width:110px' });
    const salida = h('div');
    const err = h('div', { class: 'aviso error oculto' });
    const btnImp = h('button', { class: 'btn verde', disabled: true }, 'Importar');
    const tema = h('input', { type: 'text', placeholder: 'Tema (ej. Modelo OSI)', value: ev.asignatura || '' });
    const cantidad = h('input', { type: 'number', min: 1, max: 100, value: 10, style: 'width:90px' });
    const cajaPrompt = h('div', { class: 'prompt-caja oculto' });
    const btnCopiar = h('button', { class: 'btn chico sec oculto', type: 'button' }, 'Copiar prompt');

    const formato = h('details', { style: 'margin:6px 0 12px' },
      h('summary', { style: 'cursor:pointer;font-weight:600;color:var(--azul-2)' }, 'Instrucciones del formato AIKEN'),
      h('ol', { style: 'font-size:.9rem;margin:8px 0;padding-left:20px' },
        h('li', {}, 'La pregunta va en una línea (puede ocupar varias si no empiezan con letra y punto).'),
        h('li', {}, 'Cada opción en su propia línea: ', h('code', {}, 'A. texto'), ', ', h('code', {}, 'B. texto'), '… (también se acepta ', h('code', {}, 'A)'), '). Mínimo 2 opciones.'),
        enc ? h('li', {}, 'En encuestas NO se escribe ANSWER.')
          : h('li', {}, 'Después de las opciones: ', h('code', {}, 'ANSWER: B'), ' (la letra correcta). Varias correctas: ', h('code', {}, 'ANSWER: A, C'), '.'),
        enc ? null : h('li', {}, 'Opcional después de ANSWER: ', h('code', {}, 'RETRO: explicación'), ', ', h('code', {}, 'TIEMPO: 45'), ' (segundos)', ev.modo_puntaje === 'personalizado' ? [', ', h('code', {}, 'PUNTOS: 2')] : '', '.'),
        enc ? null : h('li', {}, 'Si las opciones son exactamente ', h('code', {}, 'A. Verdadero'), ' y ', h('code', {}, 'B. Falso'), ' se crea una pregunta de Verdadero/Falso.'),
        h('li', {}, 'Deja una línea en blanco entre pregunta y pregunta. Sin números, viñetas ni negritas.'),
        h('li', {}, 'Relación y ordenamiento no existen en AIKEN: agrégalas con "+ Agregar pregunta".')));

    const generar = h('details', { style: 'margin:0 0 12px' },
      h('summary', { style: 'cursor:pointer;font-weight:600;color:var(--azul-2)' }, 'Prompt para generar las preguntas con IA (ChatGPT, Gemini, Claude…)'),
      h('div', { class: 'fila', style: 'margin:8px 0' }, tema, cantidad,
        h('button', { class: 'btn chico', type: 'button', onclick: async () => {
          const r = await api(`/api/docente/aiken/prompt?tema=${encodeURIComponent(tema.value)}&cantidad=${cantidad.value}&encuesta=${enc ? 1 : 0}`);
          cajaPrompt.textContent = r.prompt; cajaPrompt.classList.remove('oculto'); btnCopiar.classList.remove('oculto');
        } }, 'Generar prompt'), btnCopiar),
      cajaPrompt,
      h('p', { class: 'tenue', style: 'font-size:.85rem;margin:6px 0 0' }, 'Copia el prompt, pégalo en la IA (con internet, en otro momento) y luego pega aquí la respuesta. Revisa la vista previa antes de importar.'));
    btnCopiar.onclick = async () => {
      try { await navigator.clipboard.writeText(cajaPrompt.textContent); btnCopiar.textContent = '✓ Copiado'; }
      catch { const r = document.createRange(); r.selectNodeContents(cajaPrompt); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); document.execCommand('copy'); btnCopiar.textContent = '✓ Copiado'; }
      setTimeout(() => { btnCopiar.textContent = 'Copiar prompt'; }, 1800);
    };

    let temporizador = null;
    const vistaPrevia = async () => {
      err.classList.add('oculto');
      salida.innerHTML = '';
      btnImp.disabled = true;
      if (!area.value.trim()) return;
      try {
        const r = await api(`/api/docente/evaluaciones/${ev.id_evaluacion}/importar`, { method: 'POST', body: JSON.stringify({ texto: area.value, tiempo: tiempo.value, vista_previa: true }) });
        salida.append(h('div', { class: 'aviso ' + (r.errores.length ? 'info' : 'ok') },
          h('b', {}, `${r.preguntas.length} pregunta(s) lista(s) para importar`), r.errores.length ? ` · ${r.errores.length} con errores (no se importarán)` : ''));
        if (r.errores.length) salida.append(h('div', { class: 'aviso error' }, h('b', {}, 'Revisa estas preguntas:'),
          h('ul', { style: 'margin:6px 0 0;padding-left:18px' }, r.errores.map(e => h('li', {}, `Pregunta ${e.bloque}${e.linea ? ` (línea ${e.linea})` : ''}: ${e.mensaje}`, e.texto ? h('span', { class: 'tenue' }, ` — "${e.texto}"`) : null)))));
        if (r.preguntas.length) salida.append(h('ol', { class: 'tenue', style: 'font-size:.88rem;max-height:200px;overflow:auto;padding-left:22px' },
          r.preguntas.map(p => h('li', {}, h('span', { style: 'color:var(--texto)' }, p.texto_pregunta), ' — ',
            p.opciones.map(o => (o.es_correcta ? '✔ ' : '') + o.texto_opcion).join(' | '), p.tipo_pregunta === 'verdadero_falso' ? ' (V/F)' : ''))));
        btnImp.disabled = !r.preguntas.length;
        btnImp.textContent = `Importar ${r.preguntas.length} pregunta(s)`;
      } catch (e) { err.textContent = e.message; err.classList.remove('oculto'); }
    };
    area.addEventListener('input', () => { clearTimeout(temporizador); temporizador = setTimeout(vistaPrevia, 400); });
    tiempo.addEventListener('change', vistaPrevia);
    btnImp.onclick = async () => {
      try {
        const r = await api(`/api/docente/evaluaciones/${ev.id_evaluacion}/importar`, { method: 'POST', body: JSON.stringify({ texto: area.value, tiempo: tiempo.value }) });
        cerrarModal(); await abrirEditor(ev.id_evaluacion);
        avisar(`Se importaron ${r.importadas} pregunta(s).` + (r.errores.length ? ` ${r.errores.length} no se importaron por errores.` : ''));
      } catch (e) { err.textContent = e.message; err.classList.remove('oculto'); }
    };
    abrirModal(h('h2', {}, 'Importar preguntas (formato AIKEN)'),
      h('p', { class: 'tenue', style: 'margin:0 0 4px' }, 'Pega el texto y se crearán todas las preguntas automáticamente. Se agregan después de las que ya existen.'),
      formato, generar, area,
      h('div', { class: 'fila', style: 'margin-top:8px' }, h('label', { style: 'margin:0' }, 'Tiempo por pregunta (s) si no se indica TIEMPO:'), tiempo),
      salida, err,
      h('div', { class: 'fila', style: 'margin-top:16px;justify-content:flex-end' },
        h('button', { class: 'btn sec', onclick: cerrarModal }, 'Cancelar'), btnImp));
    $('modalCuerpo').classList.add('ancho');
    area.focus();
  }

  // Formulario de pregunta: el editor de opciones cambia según el tipo.
  function formPregunta(p) {
    const enc = evalActual.tipo_actividad === 'encuesta';
    const tiposPermitidos = enc ? { opcion_multiple: 'Opción múltiple (encuesta)' } : TIPOS;
    const tipo = h('select', {}, Object.entries(tiposPermitidos).map(([k, v]) => h('option', { value: k, selected: p && p.tipo_pregunta === k }, v)));
    const texto = h('textarea', {}, p ? p.texto_pregunta : '');
    const tiempo = h('input', { type: 'number', min: 5, max: 600, value: p ? p.tiempo_limite_segundos : 30 });
    const ev = evalActual;
    const equitativo = ev.modo_puntaje === 'equitativo';
    const valorInicial = p ? (p.puntaje_personalizado ?? p.puntaje_asignado) : (equitativo ? 1 : Math.max(1, ev.escala - ev.preguntas.reduce((a, x) => a + (x.puntaje_personalizado ?? x.puntaje_asignado), 0)));
    const puntos = h('input', { type: 'number', min: 0.1, step: 0.1, value: fmtPts(valorInicial) });
    const nTotal = ev.preguntas.length + (p ? 0 : 1);
    const sumaOtras = ev.preguntas.filter(x => !p || x.id_pregunta !== p.id_pregunta).reduce((a, x) => a + (x.puntaje_personalizado ?? x.puntaje_asignado), 0);
    const indicadorVivo = h('div');
    const pintarIndicador = () => { indicadorVivo.innerHTML = ''; indicadorVivo.append(indicadorPuntaje(ev, sumaOtras + (parseFloat(puntos.value) || 0))); };
    puntos.addEventListener('input', pintarIndicador);
    const campoPuntaje = enc ? null : equitativo
      ? h('div', { class: 'crece' }, h('label', {}, 'Puntaje (automático)'), h('div', { class: 'aviso info', style: 'margin:0;padding:11px 14px' }, `${fmtPts(ev.escala / nTotal)} pts (${ev.escala} ÷ ${nTotal})`))
      : h('div', { class: 'crece' }, h('label', {}, 'Puntaje de esta pregunta'), puntos);
    if (!equitativo && !enc) pintarIndicador();
    const retro = h('textarea', { placeholder: 'Explicación que verá el alumno al responder' }, p ? p.retroalimentacion : '');
    if (enc) retro.value = '';
    const zona = h('div');
    const err = h('div', { class: 'aviso error oculto' });
    let filas = [];

    const ayuda = {
      opcion_multiple: enc ? 'Escribe las opciones que podrá elegir la persona (no hay respuesta correcta).' : 'Escribe las opciones y marca la(s) correcta(s).',
      verdadero_falso: 'Marca cuál es la respuesta correcta.',
      relacion: 'Escribe cada elemento y su pareja correcta. Al alumno se le mostrarán las parejas mezcladas.',
      ordenamiento: 'Escribe los elementos en el ORDEN CORRECTO. Al alumno se le mostrarán desordenados.',
    };

    function pintarOpciones(iniciales) {
      const t = tipo.value;
      zona.innerHTML = '';
      zona.append(h('label', {}, 'Opciones'), h('p', { class: 'tenue', style: 'margin:0 0 8px;font-size:.9rem' }, ayuda[t]));
      const lista = h('div'); zona.append(lista);
      filas = [];
      const agregar = (o = {}) => {
        const txt = h('input', { type: 'text', value: o.texto_opcion || '', placeholder: t === 'relacion' ? 'Elemento' : 'Texto de la opción', readonly: t === 'verdadero_falso' });
        const extra = t === 'relacion' ? h('input', { type: 'text', value: o.pareja || '', placeholder: 'Pareja correcta' })
          : enc ? null : (t === 'opcion_multiple' || t === 'verdadero_falso') ? h('input', { type: t === 'verdadero_falso' ? 'radio' : 'checkbox', name: 'correcta', checked: !!o.es_correcta, title: 'Correcta', style: 'width:22px;height:22px' }) : null;
        const fila = h('div', { class: 'op-editor' },
          t === 'ordenamiento' ? h('b', { style: 'width:22px' }, filas.length + 1) : null, txt, extra,
          t !== 'verdadero_falso' ? h('button', { class: 'x', type: 'button', title: 'Quitar', onclick: () => { fila.remove(); filas = filas.filter(f => f.fila !== fila); } }, '✕') : null);
        filas.push({ fila, txt, extra });
        lista.append(fila);
      };
      let base = iniciales && iniciales.length ? iniciales : null;
      if (t === 'verdadero_falso') {
        const correctaEsV = base ? !!(base.find(o => /^verdadero$/i.test(o.texto_opcion)) || {}).es_correcta : true;
        base = [{ texto_opcion: 'Verdadero', es_correcta: correctaEsV }, { texto_opcion: 'Falso', es_correcta: !correctaEsV }];
      }
      if (t === 'ordenamiento' && base) base = [...base].sort((a, b) => (a.orden_correcto || 0) - (b.orden_correcto || 0));
      (base || [{}, {}, {}].slice(0, t === 'opcion_multiple' ? 4 : 3).concat(t === 'opcion_multiple' ? [{}] : [])).forEach(agregar);
      if (t !== 'verdadero_falso') zona.append(h('button', { class: 'btn chico sec', type: 'button', onclick: () => agregar() }, '+ Agregar'));
    }
    tipo.onchange = () => pintarOpciones(null);
    pintarOpciones(p ? p.opciones : null);

    abrirModal(h('h2', {}, p ? 'Editar pregunta' : 'Nueva pregunta'),
      h('label', {}, 'Tipo de reactivo'), tipo,
      h('label', {}, 'Pregunta'), texto,
      h('div', { class: 'fila' },
        h('div', { class: 'crece' }, h('label', {}, 'Tiempo límite (segundos)'), tiempo),
        campoPuntaje),
      equitativo || enc ? null : indicadorVivo,
      zona,
      enc ? null : h('label', {}, 'Retroalimentación (opcional)'), enc ? null : retro, err,
      h('div', { class: 'fila', style: 'margin-top:16px;justify-content:flex-end' },
        h('button', { class: 'btn sec', onclick: cerrarModal }, 'Cancelar'),
        h('button', { class: 'btn', onclick: async () => {
          const t = tipo.value;
          const opciones = filas.map(f => ({
            texto_opcion: f.txt.value,
            es_correcta: f.extra && f.extra.type !== 'text' ? f.extra.checked : false,
            pareja: t === 'relacion' ? f.extra.value : null,
          }));
          const body = JSON.stringify({ tipo_pregunta: t, texto_pregunta: texto.value, tiempo_limite_segundos: tiempo.value,
            puntaje_asignado: puntos.value, retroalimentacion: retro.value, opciones });
          try {
            if (p) await api(`/api/docente/evaluaciones/${evalActual.id_evaluacion}/preguntas/${p.id_pregunta}`, { method: 'PUT', body });
            else await api(`/api/docente/evaluaciones/${evalActual.id_evaluacion}/preguntas`, { method: 'POST', body });
            cerrarModal(); abrirEditor(evalActual.id_evaluacion);
          } catch (e) { err.textContent = e.message; err.classList.remove('oculto'); }
        } }, 'Guardar pregunta')));
  }

  // ---------- Sesiones ----------
  let cacheSesiones = [];
  async function cargarSesiones() {
    const [r1, r2] = await Promise.all([api('/api/docente/sesiones'), api('/api/docente/asignaturas')]);
    cacheSesiones = r1.sesiones; cacheAsignaturas = r2.asignaturas;
    pintarSesiones();
    mostrar('vSesiones');
  }
  function filaSesion(s, conActividad, alVolver) {
    return h('tr', {},
      h('td', {}, s.grupo ? h('span', { class: 'chip', style: 'margin-right:6px' }, s.grupo) : null, h('b', {}, s.nombre_sesion)),
      conActividad ? h('td', {}, s.titulo, h('div', { class: 'tenue', style: 'font-size:.82rem' }, `${TIPOS_ACT[s.tipo_actividad] || ''}${s.asignatura ? ' · ' + s.asignatura : ''}`)) : null,
      h('td', {}, h('code', {}, s.codigo_acceso)),
      h('td', {}, h('span', { class: `chip ${s.estado}` }, { espera: 'En espera', activa: 'En curso', finalizada: 'Finalizada' }[s.estado] || s.estado)), h('td', {}, s.num_participantes),
      h('td', {}, s.fecha_creacion.slice(0, 16)),
      h('td', { style: 'white-space:nowrap' },
        h('button', { class: 'btn chico', onclick: () => abrirMonitor(s.id_sesion, conActividad ? null : s.id_evaluacion) }, s.estado === 'finalizada' ? 'Resultados' : 'Abrir'), ' ',
        h('button', { class: 'btn chico sec', onclick: async () => {
          if (!confirm('¿Eliminar la sesión y todas sus respuestas?')) return;
          await api(`/api/docente/sesiones/${s.id_sesion}`, { method: 'DELETE' }); alVolver();
        } }, 'Eliminar')));
  }
  async function pintarSesionesDeActividad(idEval) {
    const { sesiones } = await api('/api/docente/sesiones');
    const mias = sesiones.filter(s => s.id_evaluacion === idEval);
    const tb = $('edSesiones'); tb.innerHTML = '';
    if (!mias.length) tb.append(h('tr', {}, h('td', { colspan: 6, class: 'tenue' }, 'Todavía no se ha aplicado. Usa "Crear sesión" y elige el grupo.')));
    mias.forEach(s => tb.append(filaSesion(s, false, () => abrirEditor(idEval))));
  }
  function pintarSesiones() {
    const chips = $('fAsigSes'); chips.innerHTML = '';
    pintarChipsAsignatura(chips, cacheSesiones, () => { filtroGrupo = ''; pintarSesiones(); }, false);
    let lista = cacheSesiones.filter(coincideAsig);
    // Con una asignatura elegida aparecen sus grupos (5C, 7C…).
    const asig = cacheAsignaturas.find(a => String(a.id_asignatura) === filtroAsig);
    if (asig) {
      const fila = h('div', { class: 'chips-filtro', style: 'width:100%;margin-top:6px' }, h('span', { class: 'tenue', style: 'align-self:center;font-size:.9rem' }, 'Grupo:'));
      const chipG = (valor, texto, n) => h('button', { class: 'chip-btn' + (filtroGrupo === valor ? ' activo' : ''), type: 'button',
        onclick: () => { filtroGrupo = valor; pintarSesiones(); } }, texto, h('small', {}, n));
      fila.append(chipG('', 'Todos', lista.length));
      asig.grupos.forEach(g => fila.append(chipG(String(g.id_grupo), g.nombre, lista.filter(s => s.id_grupo === g.id_grupo).length)));
      const sinG = lista.filter(s => !s.id_grupo).length;
      if (sinG) fila.append(chipG('sin', 'Sin grupo', sinG));
      fila.append(h('button', { class: 'chip-btn nuevo', type: 'button', onclick: administrarAsignaturas }, '+ Grupo'));
      chips.append(fila);
      if (filtroGrupo) lista = lista.filter(s => (filtroGrupo === 'sin' ? !s.id_grupo : String(s.id_grupo) === filtroGrupo));
    } else filtroGrupo = '';
    const tb = $('tSesiones'); tb.innerHTML = '';
    if (!lista.length) tb.append(h('tr', {}, h('td', { colspan: 7, class: 'tenue' }, cacheSesiones.length ? 'No hay sesiones en esta asignatura.' : 'No hay sesiones. Crea una para aplicar una actividad.')));
    lista.forEach(s => tb.append(filaSesion(s, true, cargarSesiones)));
  }
  $('btnNuevaSesion').onclick = () => formSesion(null);

  // Casillas de "qué ven los alumnos" según el tipo de actividad.
  function opcionesAlumno(tipo, valores, alCambiar) {
    const lista = tipo === 'encuesta' ? [
      ['mostrar_resultados', 'Ver los resultados generales al terminar', 'Porcentaje de cada opción (anónimo).'],
      ['mostrar_conteo', 'Ver cuántas personas se registraron', 'Se muestra en la sala de espera y al terminar.'],
    ] : [
      ['mostrar_retro', 'Retroalimentación inmediata', 'Después de cada pregunta ve si acertó y la respuesta correcta.'],
      ['mostrar_calificacion', 'Ver su propia calificación al terminar', 'Cada alumno ve solo la suya.'],
      ['mostrar_ranking', 'Ver la clasificación y calificaciones de los demás', 'Desactivado: nadie ve las calificaciones de otros (solo tú).'],
      ['mostrar_conteo', 'Ver cuántos alumnos se registraron', 'Se muestra en la sala de espera y al terminar.'],
    ];
    const cajas = {};
    const els = lista.map(([k, t, sub]) => {
      cajas[k] = h('input', { type: 'checkbox', checked: !!valores[k], onchange: () => alCambiar && alCambiar({ [k]: cajas[k].checked }) });
      return h('label', { class: 'opcion-sw' }, cajas[k], h('span', {}, t, h('small', {}, sub)));
    });
    return { els, valores: () => Object.fromEntries(Object.entries(cajas).map(([k, c]) => [k, c.checked])) };
  }
  function controlesCronometro(valores, alCambiar) {
    const crono = h('select', {},
      h('option', { value: 'ninguno', selected: valores.cronometro === 'ninguno' }, 'No mostrar tiempo'),
      h('option', { value: 'transcurrido', selected: valores.cronometro === 'transcurrido' }, 'Tiempo transcurrido'),
      h('option', { value: 'restante', selected: valores.cronometro === 'restante' }, 'Tiempo restante (cuenta regresiva)'));
    const dur = h('input', { type: 'number', min: 0, max: 600, value: valores.duracion_min || 0 });
    const aviso = h('p', { class: 'tenue', style: 'font-size:.82rem;margin:4px 0 0' });
    const pintar = () => { aviso.textContent = Number(dur.value) > 0 ? `Al cumplirse ${dur.value} min la actividad se cierra sola.` : 'Sin límite: tú la finalizas.'; };
    pintar();
    if (alCambiar) {
      crono.onchange = () => alCambiar({ cronometro: crono.value, duracion_min: Number(dur.value) });
      dur.onchange = () => { pintar(); alCambiar({ cronometro: crono.value, duracion_min: Number(dur.value) }); };
    } else dur.oninput = pintar;
    return { els: [h('div', { class: 'fila' },
      h('div', { style: 'flex:2 1 200px' }, h('label', {}, 'Tiempo en pantalla del docente'), crono),
      h('div', { style: 'flex:1 1 110px' }, h('label', {}, 'Duración (min)'), dur)), aviso],
      valores: () => ({ cronometro: crono.value, duracion_min: Number(dur.value) }) };
  }

  async function formSesion(idEval) {
    const [{ evaluaciones }, { asignaturas }, { grupos: gruposSinAsig }] = await Promise.all([api('/api/docente/evaluaciones'),
      api('/api/docente/asignaturas'), api('/api/docente/grupos?asignatura=sin')]);
    if (!evaluaciones.length) return avisar('Primero crea una evaluación o encuesta.');
    const sel = h('select', {}, evaluaciones.map(e => h('option', { value: e.id_evaluacion, selected: e.id_evaluacion === idEval },
      `${e.asignatura ? e.asignatura + ' · ' : ''}${e.titulo} (${TIPOS_ACT[e.tipo_actividad]}, ${e.num_preguntas} preg.)`)));
    const nombre = h('input', { type: 'text', placeholder: 'Opcional. Si lo dejas vacío: "Grupo · Actividad"' });
    // Grupo al que se aplica (de la asignatura de la actividad) o uno nuevo.
    const grupo = h('select');
    const grupoNuevo = h('input', { type: 'text', maxlength: 40, placeholder: 'Nombre del grupo (ej. 7C)', class: 'oculto', style: 'margin-top:8px' });
    grupo.onchange = () => { grupoNuevo.classList.toggle('oculto', grupo.value !== '__nuevo'); if (grupo.value === '__nuevo') grupoNuevo.focus(); };
    const pintarGrupos = () => {
      const ev = evaluaciones.find(e => e.id_evaluacion === Number(sel.value));
      const lista = ev && ev.id_asignatura ? ((asignaturas.find(a => a.id_asignatura === ev.id_asignatura) || {}).grupos || []) : gruposSinAsig;
      grupo.innerHTML = '';
      grupo.append(h('option', { value: '' }, '— Sin grupo —'), ...lista.map((g, i) => h('option', { value: g.id_grupo, selected: ev && ev.id_grupo ? g.id_grupo === ev.id_grupo : i === 0 }, g.nombre)),
        h('option', { value: '__nuevo' }, '+ Nuevo grupo…'));
      grupo.onchange();
    };
    const modo = h('select', {}, h('option', { value: 'matriculado' }, 'Con nombre (apellidos, nombre y número de control)'), h('option', { value: 'anonimo' }, 'Anónimo (alias)'));
    const crono = h('input', { type: 'checkbox', style: 'width:20px;height:20px' });
    const aleat = h('input', { type: 'checkbox', checked: true, style: 'width:20px;height:20px' });
    const zonaOpc = h('div');
    const filaCrono = h('label', { class: 'fila', style: 'font-weight:500' }, crono, 'Modo contrarreloj (más puntos por responder rápido)');
    let opc = null, reloj = controlesCronometro({ cronometro: 'ninguno', duracion_min: 0 });
    const DEF = {
      examen: { mostrar_retro: 1, mostrar_calificacion: 1, mostrar_ranking: 0, mostrar_conteo: 0 },
      practica: { mostrar_retro: 1, mostrar_calificacion: 1, mostrar_ranking: 1, mostrar_conteo: 1 },
      encuesta: { mostrar_resultados: 0, mostrar_conteo: 0 },
    };
    const pintarOpc = () => {
      const ev = evaluaciones.find(e => e.id_evaluacion === Number(sel.value));
      const tipo = ev ? ev.tipo_actividad : 'examen';
      opc = opcionesAlumno(tipo, DEF[tipo]);
      zonaOpc.innerHTML = '';
      zonaOpc.append(h('label', {}, 'Qué ven los alumnos'), h('div', { class: 'tarjeta', style: 'padding:6px 14px;margin:0;box-shadow:none;border:1px solid var(--borde)' }, opc.els));
      filaCrono.classList.toggle('oculto', tipo === 'encuesta');
      if (tipo === 'encuesta') modo.value = 'anonimo';
    };
    sel.onchange = () => { pintarOpc(); pintarGrupos(); };
    pintarOpc(); pintarGrupos();
    const err = h('div', { class: 'aviso error oculto' });
    abrirModal(h('h2', {}, 'Nueva sesión'),
      h('label', {}, 'Actividad'), sel,
      h('label', {}, 'Grupo'), grupo, grupoNuevo,
      h('label', {}, 'Nombre de la sesión'), nombre,
      h('label', {}, 'Registro de alumnos'), modo,
      h('label', { class: 'fila', style: 'font-weight:500' }, aleat, 'Aleatorizar orden de preguntas y opciones por alumno'),
      filaCrono,
      reloj.els, zonaOpc,
      err,
      h('div', { class: 'fila', style: 'margin-top:16px;justify-content:flex-end' },
        h('button', { class: 'btn sec', onclick: cerrarModal }, 'Cancelar'),
        h('button', { class: 'btn verde', onclick: async () => {
          try {
            if (grupo.value === '__nuevo' && !grupoNuevo.value.trim()) throw new Error('Escribe el nombre del grupo');
            const r = await api('/api/docente/sesiones', { method: 'POST', body: JSON.stringify({ id_evaluacion: Number(sel.value),
              nombre_sesion: nombre.value.trim(), modo_registro: modo.value,
              id_grupo: grupo.value && grupo.value !== '__nuevo' ? Number(grupo.value) : null,
              grupo_nuevo: grupo.value === '__nuevo' ? grupoNuevo.value : '', contrarreloj: crono.checked, aleatorizar: aleat.checked,
              ...opc.valores(), ...reloj.valores() }) });
            cerrarModal();
            document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('activo', b.dataset.tab === (idEval ? 'evaluaciones' : 'sesiones')));
            abrirMonitor(r.id, idEval || null);
          } catch (e) { err.textContent = e.message; err.classList.remove('oculto'); }
        } }, 'Crear sesión')));
  }

  // ---------- Monitor en tiempo real ----------
  $('btnVolverSes').onclick = () => {
    if (socket) { socket.disconnect(); socket = null; }
    if (origenMonitor) { document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('activo', b.dataset.tab === 'evaluaciones')); abrirEditor(origenMonitor); }
    else irA('sesiones');
  };
  let panelVisible = false;
  let ultimoPanel = null;
  let desfaseDoc = 0;
  let tickReloj = null;
  let opcionesPintadas = null;
  let estadoPrevio = null;

  function mostrarPanelDocente(v) {
    panelVisible = v;
    $('mPanel').classList.toggle('oculto', !v);
    $('btnVerPanel').classList.toggle('oculto', v);
    $('mPromedio').parentElement.classList.toggle('oculto', !v);
    $('mPanelCerrado').querySelector('.fila').classList.toggle('oculto', v);
  }
  $('btnVerPanel').onclick = () => mostrarPanelDocente(true);
  $('btnOcultarPanel').onclick = () => mostrarPanelDocente(false);
  $('btnVerQr').onclick = () => { $('mEsperaQr').classList.toggle('oculto'); $('btnVerQr').textContent = $('mEsperaQr').classList.contains('oculto') ? 'Mostrar QR para quien llegue tarde' : 'Ocultar QR'; };

  async function abrirMonitor(id, desdeActividad) {
    origenMonitor = desdeActividad || null;
    $('btnVolverSes').textContent = origenMonitor ? '← Actividad' : '← Sesiones';
    const r = await api(`/api/docente/sesiones/${id}`);
    const t0 = Date.now(); const info = await api('/api/info').catch(() => null);
    if (info) desfaseDoc = info.hora - (t0 + Date.now()) / 2;
    sesionActual = r.panel.sesion;
    opcionesPintadas = null; estadoPrevio = null;
    $('mTitulo').textContent = sesionActual.nombre_sesion;
    // Al abrir una sesión se recuerda su asignatura para volver a ella.
    if (sesionActual.id_asignatura) elegirAsignatura(sesionActual.id_asignatura);
    $('mPin').textContent = sesionActual.codigo_acceso;
    $('mUrl').textContent = r.url;
    const qr = await fetch(`/api/docente/sesiones/${id}/qr.svg?t=${token}`).then(x => x.text());
    $('mQr').innerHTML = qr; // SVG generado por el propio servidor
    $('pyQr').innerHTML = qr;
    $('pyPin').textContent = `PIN: ${sesionActual.codigo_acceso}`;
    $('pyUrl').textContent = r.url;
    $('pyTitulo').textContent = sesionActual.titulo;
    $('btnCsv').href = `/api/docente/sesiones/${id}/reporte.csv?t=${token}`;
    $('btnXlsx').href = `/api/docente/sesiones/${id}/reporte.xlsx?t=${token}`;
    mostrarPanelDocente(false);
    pintarPanel(r.panel);
    mostrar('vMonitor');
    if (socket) socket.disconnect();
    socket = io({ auth: { rol: 'docente', token, id_sesion: id } });
    socket.on('panel', pintarPanel);
    clearInterval(tickReloj);
    tickReloj = setInterval(pintarReloj, 500);
  }

  $('btnIniciar').onclick = async () => {
    try { await api(`/api/docente/sesiones/${sesionActual.id_sesion}/iniciar`, { method: 'POST' }); } catch (e) { avisar(e.message); }
  };
  $('btnFinalizar').onclick = async () => {
    if (!confirm('¿Finalizar? Quienes no hayan terminado se calificarán con lo que respondieron.')) return;
    try { await api(`/api/docente/sesiones/${sesionActual.id_sesion}/finalizar`, { method: 'POST' }); } catch (e) { avisar(e.message); }
  };
  $('btnProyectar').onclick = () => { $('proyeccion').classList.remove('oculto'); pintarReloj(); };
  $('btnCerrarPy').onclick = () => $('proyeccion').classList.add('oculto');

  const mmss = ms => { const t = Math.max(0, Math.round(ms / 1000)); const hh = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = t % 60;
    return (hh ? `${hh}:${String(m).padStart(2, '0')}` : String(m).padStart(2, '0')) + ':' + String(x).padStart(2, '0'); };

  // Pantalla "proyectable": QR mientras se espera; luego solo el tiempo (o nada) y al final "Finalizada".
  function pintarReloj() {
    if (!ultimoPanel || $('vMonitor').classList.contains('oculto')) return;
    const rl = ultimoPanel.reloj; const est = rl.estado;
    const ahora = Date.now() + desfaseDoc;
    const enEspera = est === 'espera';
    $('mEnCurso').classList.toggle('oculto', enEspera);
    if (est !== estadoPrevio) {
      // Al iniciar se oculta el QR: en pantalla solo queda el tiempo (o nada).
      $('mEsperaQr').classList.toggle('oculto', !enEspera);
      $('btnVerQr').textContent = 'Mostrar QR para quien llegue tarde';
      estadoPrevio = est;
    }
    $('pyEspera').classList.toggle('oculto', !enEspera);
    $('pyCurso').classList.toggle('oculto', enEspera);
    let etq = '', valor = '', sub = '', critico = false;
    if (est === 'finalizada') { etq = ''; valor = 'Finalizada'; sub = 'Gracias por participar.'; }
    else if (est === 'activa') {
      if (rl.cronometro === 'transcurrido') { etq = 'Tiempo transcurrido'; valor = mmss(ahora - rl.inicio_ms); }
      else if (rl.cronometro === 'restante' && rl.fin_ms) { etq = 'Tiempo restante'; const resta = rl.fin_ms - ahora; valor = mmss(resta); critico = resta < 60000; }
      else { etq = ''; valor = 'En curso'; }
      sub = rl.fin_ms && rl.cronometro !== 'restante' ? `Se cierra a las ${new Date(rl.fin_ms - desfaseDoc).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}` : '';
    }
    $('mRelojEtq').textContent = etq; $('mReloj').textContent = valor; $('mRelojSub').textContent = sub;
    $('pyRelojEtq').textContent = etq; $('pyReloj').textContent = valor;
    const texto = !/^\d/.test(valor) || valor.length > 8; // "En curso", "Finalizada" o más de una hora
    [$('mReloj'), $('pyReloj')].forEach(el => { el.classList.toggle('critico', critico); el.style.fontSize = texto ? (el.id === 'pyReloj' ? '11vw' : '2.4rem') : ''; });
    $('btnVerQr').classList.toggle('oculto', est !== 'activa');
  }

  function pintarOpciones(s) {
    const clave = JSON.stringify([s.id_sesion, s.mostrar_retro, s.mostrar_calificacion, s.mostrar_ranking, s.mostrar_resultados, s.mostrar_conteo, s.cronometro, s.duracion_min]);
    if (opcionesPintadas === clave) return;
    opcionesPintadas = clave;
    const enviar = async cambio => {
      try { await api(`/api/docente/sesiones/${s.id_sesion}/opciones`, { method: 'PUT', body: JSON.stringify(cambio) }); }
      catch (e) { avisar(e.message); opcionesPintadas = null; pintarOpciones(sesionActual); }
    };
    const o = opcionesAlumno(s.tipo_actividad, s, enviar);
    const c = controlesCronometro(s, enviar);
    const caja = $('mOpciones'); caja.innerHTML = '';
    caja.append(...o.els, h('div', { style: 'margin-top:8px' }, ...c.els));
  }

  function pintarPanel(p) {
    if (!sesionActual || p.sesion.id_sesion !== sesionActual.id_sesion) return;
    sesionActual = p.sesion;
    ultimoPanel = p;
    const enc = p.sesion.tipo_actividad === 'encuesta';
    const est = p.sesion.estado;
    $('mEstado').textContent = { espera: 'En espera', activa: 'En curso', finalizada: 'Finalizada' }[est];
    $('mEstado').className = `chip ${est}`;
    $('btnIniciar').classList.toggle('oculto', est !== 'espera');
    $('btnFinalizar').classList.toggle('oculto', est !== 'activa');
    $('btnIniciar').textContent = enc ? '▶ Iniciar encuesta' : '▶ Iniciar evaluación';
    $('btnFinalizar').textContent = enc ? '■ Finalizar encuesta' : '■ Finalizar evaluación';
    $('mAyuda').textContent = est === 'espera' ? 'Los alumnos que ingresen verán una sala de espera hasta que inicies.'
      : est === 'activa' ? 'Cada alumno avanza a su ritmo. Tu pantalla solo muestra el tiempo; abre el panel para ver detalles.'
      : 'Sesión cerrada. Descarga los reportes.';
    pintarOpciones(p.sesion);
    pintarReloj();
    const ps = p.participantes;
    $('mConectados').textContent = ps.filter(x => x.en_linea).length;
    $('mRegistrados').textContent = ps.length;
    $('mTerminados').textContent = ps.filter(x => x.terminado).length;
    $('mPromedio').textContent = p.promedio == null ? '—' : p.promedio.toFixed(1);
    $('mPromedioEtq').textContent = enc ? 'Promedio (no aplica)' : `Promedio (0-${p.sesion.escala || 10})`;

    const cab = $('mAlumnosCab'); cab.innerHTML = '';
    cab.append(h('tr', {}, h('th', {}, '#'), h('th', {}, 'Alumno'), h('th', {}, 'Progreso'), enc ? null : h('th', {}, 'Aciertos'), enc ? null : h('th', {}, 'Calif.')));
    const tb = $('mAlumnos'); tb.innerHTML = '';
    if (!ps.length) tb.append(h('tr', {}, h('td', { colspan: 5, class: 'tenue' }, 'Esperando a que los alumnos ingresen…')));
    ps.forEach((a, i) => tb.append(h('tr', {},
      h('td', {}, i + 1),
      h('td', {}, h('span', { class: 'punto' + (a.en_linea ? ' on' : ''), title: a.en_linea ? 'Conectado' : 'Desconectado' }), a.nombre_alumno,
        a.matricula ? h('div', { class: 'tenue', style: 'font-size:.82rem;margin-left:15px' }, a.matricula) : null),
      h('td', {}, h('div', { class: 'fila', style: 'flex-wrap:nowrap' },
        h('div', { class: 'barra-prog crece' }, h('div', { style: `width:${(100 * a.contestadas) / p.total_preguntas}%` })),
        h('small', {}, `${a.contestadas}/${p.total_preguntas}`))),
      enc ? null : h('td', {}, a.aciertos),
      enc ? null : h('td', {}, a.calificacion_final == null ? '—' : h('b', {}, a.calificacion_final.toFixed(1))))));

    $('mPorPregunta').classList.toggle('oculto', enc);
    $('mEncuesta').classList.toggle('oculto', !enc);
    if (enc) {
      const c = $('mEncuestaCuerpo'); c.innerHTML = '';
      p.encuesta.forEach(q => c.append(h('div', { style: 'margin-bottom:14px' },
        h('b', {}, `${q.numero}. ${q.texto}`), h('span', { class: 'tenue', style: 'font-size:.85rem' }, `  (${q.total} respuesta${q.total === 1 ? '' : 's'})`),
        q.opciones.map(o => h('div', { class: 'barra-enc' }, h('span', { class: 'txt' }, o.texto),
          h('div', { class: 'barra-prog' }, h('div', { style: `width:${o.pct}%` })), h('span', { class: 'n' }, `${o.n} · ${o.pct}%`))))));
      return;
    }
    const tp = $('mPreguntas'); tp.innerHTML = '';
    p.por_pregunta.forEach(q => {
      const pct = q.respuestas ? Math.round((100 * q.aciertos) / q.respuestas) : 0;
      tp.append(h('tr', {},
        h('td', {}, q.numero),
        h('td', {}, q.texto, h('div', { class: 'tenue', style: 'font-size:.82rem' }, TIPOS[q.tipo])),
        h('td', {}, q.respuestas),
        h('td', {}, h('div', { class: 'fila', style: 'flex-wrap:nowrap' },
          h('div', { class: 'barra-prog crece' }, h('div', { style: `width:${pct}%;background:${pct >= 70 ? 'var(--verde)' : pct >= 40 ? 'var(--ambar)' : 'var(--rojo)'}` })),
          h('small', {}, `${pct}%`))),
        h('td', {}, q.respuestas ? `${(q.tiempo_promedio / 1000).toFixed(1)} s` : '—')));
    });
  }

  // ---------- Modal ----------
  function abrirModal(...contenido) {
    const c = $('modalCuerpo'); c.innerHTML = ''; c.classList.remove('ancho');
    c.append(...contenido.flat(3).filter(Boolean));
    $('modal').classList.remove('oculto');
  }
  function cerrarModal() { $('modal').classList.add('oculto'); }
  $('modal').addEventListener('click', e => { if (e.target.id === 'modal') cerrarModal(); });

  // Arranque: si hay token guardado se valida pidiendo la lista de evaluaciones.
  if (token) { entrar(); } else mostrar('vLogin');
})();
