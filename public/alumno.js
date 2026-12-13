// PWA del estudiante: ingreso por PIN/QR, respuesta de preguntas con temporizador sincronizado
// y retroalimentación inmediata. Toda la comunicación es con la laptop del docente (red local).
(() => {
  const $ = id => document.getElementById(id);
  const vistas = ['vPin', 'vRegistro', 'vEspera', 'vPregunta', 'vRetro', 'vFinal'];
  const mostrar = v => vistas.forEach(x => $(x).classList.toggle('oculto', x !== v));
  const LETRAS = 'ABCDEFGH';

  const almacen = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* modo privado */ } },
  };

  let pin = '';
  let sesionInfo = null;
  let socket = null;
  let desfase = 0;          // hora del servidor - hora del teléfono (ms)
  let pregunta = null;
  let respuesta = null;
  let intervalo = null;
  let enviando = false;

  // Registra el service worker para que la interfaz cargue aunque se recargue la página sin red.
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

  async function api(url, opts = {}) {
    const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const j = await r.json().catch(() => ({ ok: false, error: 'Respuesta inválida del servidor' }));
    if (!j.ok) throw new Error(j.error || 'Error');
    return j;
  }
  function error(el, msg) { $(el).textContent = msg; $(el).classList.toggle('oculto', !msg); }

  // ---------- 1. PIN ----------
  $('fPin').addEventListener('submit', async e => {
    e.preventDefault();
    await validarPin($('pin').value.trim());
  });

  async function validarPin(valor) {
    error('errPin', '');
    try {
      const { sesion } = await api(`/api/sesion/${encodeURIComponent(valor)}`);
      pin = valor;
      sesionInfo = sesion;
      if (sesion.estado === 'finalizada' && !almacen.get(`eval_token_${pin}`)) throw new Error('Esta sesión ya terminó');
      const token = almacen.get(`eval_token_${pin}`);
      if (token) return conectar(token);
      $('regTitulo').textContent = sesion.titulo;
      $('regSub').textContent = sesion.nombre_sesion !== sesion.titulo ? sesion.nombre_sesion : '';
      const anonimo = sesion.modo_registro === 'anonimo';
      $('grpMatricula').classList.toggle('oculto', anonimo);
      $('grpNombreCompleto').classList.toggle('oculto', anonimo);
      $('grpAlias').classList.toggle('oculto', !anonimo);
      mostrar('vRegistro');
      (anonimo ? $('nombre') : $('apPaterno')).focus();
    } catch (err) {
      mostrar('vPin');
      error('errPin', err.message === 'Failed to fetch' ? 'No hay conexión con el servidor del aula. Verifica que estés en la red Wi-Fi correcta.' : err.message);
    }
  }

  // ---------- 2. Registro ----------
  $('fRegistro').addEventListener('submit', async e => {
    e.preventDefault();
    error('errReg', '');
    try {
      const anonimo = sesionInfo && sesionInfo.modo_registro === 'anonimo';
      const datos = anonimo ? { pin, nombre: $('nombre').value }
        : { pin, apellido_paterno: $('apPaterno').value, apellido_materno: $('apMaterno').value, nombres: $('nombres').value, matricula: $('matricula').value };
      const r = await api('/api/ingresar', { method: 'POST', body: JSON.stringify(datos) });
      almacen.set(`eval_token_${pin}`, r.token);
      conectar(r.token);
    } catch (err) { error('errReg', err.message); }
  });

  // ---------- Conexión en tiempo real ----------
  function conectar(token) {
    if (socket) socket.disconnect();
    socket = io({ auth: { rol: 'alumno', token }, reconnectionDelay: 500, reconnectionDelayMax: 3000 });
    socket.on('connect', () => { $('conexion').classList.add('oculto'); sincronizarReloj(); });
    socket.on('disconnect', () => $('conexion').classList.remove('oculto'));
    socket.on('connect_error', () => $('conexion').classList.remove('oculto'));
    socket.on('error_auth', () => {
      // El registro ya no existe (p. ej. el docente eliminó la sesión): volver a empezar.
      try { localStorage.removeItem(`eval_token_${pin}`); } catch {}
      socket.disconnect();
      mostrar('vPin');
      error('errPin', 'Tu registro ya no es válido. Ingresa de nuevo.');
    });
    socket.on('bienvenida', d => {
      $('nombreAlumno').textContent = d.nombre;
      $('espNombre').textContent = d.nombre;
      $('espTitulo').textContent = d.sesion.titulo;
      sesionInfo = { ...sesionInfo, ...d.sesion };
      $('espTexto').textContent = d.sesion.tipo_actividad === 'encuesta' ? 'Espera a que se inicie la encuesta.' : 'Espera a que tu docente inicie la evaluación.';
      pintarConteo(d.sesion.conteo);
      // Si estaba viendo una retroalimentación, no la interrumpe; en otro caso pide la pregunta actual.
      if ($('vRetro').classList.contains('oculto')) siguiente();
    });
    socket.on('inicio', d => { if (d) sesionInfo = { ...sesionInfo, ...d }; siguiente(); });
    socket.on('finalizada', () => { detenerReloj(); sesionInfo = { ...sesionInfo, reloj: { ...(sesionInfo.reloj || {}), estado: 'finalizada' } }; siguiente(); });
    socket.on('conteo', pintarConteo);
    socket.on('refrescar', () => { if (!$('vFinal').classList.contains('oculto')) siguiente(); });
    // El docente cambió lo que pueden ver: si ya terminó se actualiza su pantalla final.
    socket.on('actualizar', d => {
      sesionInfo = { ...sesionInfo, ...d };
      pintarConteo(d.conteo);
      if (!$('vFinal').classList.contains('oculto')) siguiente();
    });
  }

  // Sincroniza el reloj con el servidor (se toma la muestra con menor tiempo de ida y vuelta).
  async function sincronizarReloj() {
    let mejor = { rtt: Infinity, off: 0 };
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      const ts = await new Promise(res => socket.timeout(3000).emit('hora', (err, t) => res(err ? null : t)));
      const t1 = Date.now();
      if (ts && t1 - t0 < mejor.rtt) mejor = { rtt: t1 - t0, off: ts - (t0 + (t1 - t0) / 2) };
    }
    if (mejor.rtt !== Infinity) desfase = mejor.off;
  }
  const ahoraServidor = () => Date.now() + desfase;

  function pintarConteo(c) {
    ['espConteo', 'fConteo'].forEach(id => {
      $(id).classList.toggle('oculto', !c);
      if (c) $(id).textContent = `${c.registrados} registrado${c.registrados === 1 ? '' : 's'} · ${c.terminados} terminaron`;
    });
  }

  function siguiente() {
    socket.emit('siguiente', r => {
      if (!r || r.error) return;
      if (r.espera) return mostrar('vEspera');
      if (r.fin) return mostrarFinal(r.resultado);
      if (r.pregunta) mostrarPregunta(r.pregunta);
    });
  }

  // ---------- 4. Pregunta ----------
  function mostrarPregunta(p) {
    pregunta = p;
    respuesta = null;
    enviando = false;
    $('pNum').textContent = p.encuesta ? `Pregunta ${p.numero} de ${p.total}`
      : `Pregunta ${p.numero} de ${p.total} · ${p.puntaje_asignado} pt${p.puntaje_asignado === 1 ? '' : 's'}${p.contrarreloj ? ' · ⚡ contrarreloj' : ''}`;
    $('pTexto').textContent = p.texto_pregunta;
    const cuerpo = $('pCuerpo');
    cuerpo.innerHTML = '';
    $('btnEnviar').disabled = true;

    if (p.tipo_pregunta === 'opcion_multiple' || p.tipo_pregunta === 'verdadero_falso') {
      const cont = document.createElement('div');
      cont.className = 'opciones' + (p.tipo_pregunta === 'verdadero_falso' ? ' vf' : '');
      p.opciones.forEach((o, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'opcion';
        if (p.tipo_pregunta === 'opcion_multiple') {
          const l = document.createElement('span'); l.className = 'letra'; l.textContent = LETRAS[i]; b.appendChild(l);
        }
        const t = document.createElement('span'); t.textContent = o.texto; b.appendChild(t);
        b.onclick = () => {
          cont.querySelectorAll('.opcion').forEach(x => x.classList.remove('sel'));
          b.classList.add('sel');
          respuesta = { id_opcion: o.id_opcion };
          $('btnEnviar').disabled = false;
        };
        cont.appendChild(b);
      });
      cuerpo.appendChild(cont);
    } else if (p.tipo_pregunta === 'relacion') {
      const cont = document.createElement('div');
      cont.className = 'opciones';
      const pares = {};
      p.izquierda.forEach(o => {
        const caja = document.createElement('div'); caja.className = 'par';
        const b = document.createElement('b'); b.textContent = o.texto; caja.appendChild(b);
        const s = document.createElement('select');
        s.innerHTML = '<option value="">— Elige la pareja —</option>';
        p.derecha.forEach(d => { const op = document.createElement('option'); op.value = d; op.textContent = d; s.appendChild(op); });
        s.onchange = () => {
          pares[o.id_opcion] = s.value;
          respuesta = { pares: { ...pares } };
          $('btnEnviar').disabled = p.izquierda.some(x => !pares[x.id_opcion]);
        };
        caja.appendChild(s); cont.appendChild(caja);
      });
      cuerpo.appendChild(cont);
    } else if (p.tipo_pregunta === 'ordenamiento') {
      let orden = p.opciones.slice();
      const cont = document.createElement('div');
      cont.className = 'opciones';
      const pintar = () => {
        cont.innerHTML = '';
        orden.forEach((o, i) => {
          const fila = document.createElement('div'); fila.className = 'orden-item';
          const n = document.createElement('span'); n.className = 'num'; n.textContent = i + 1;
          const t = document.createElement('span'); t.className = 'txt'; t.textContent = o.texto;
          const sub = document.createElement('button'); sub.type = 'button'; sub.textContent = '▲'; sub.disabled = i === 0; sub.setAttribute('aria-label', 'Subir');
          const baj = document.createElement('button'); baj.type = 'button'; baj.textContent = '▼'; baj.disabled = i === orden.length - 1; baj.setAttribute('aria-label', 'Bajar');
          sub.onclick = () => { [orden[i - 1], orden[i]] = [orden[i], orden[i - 1]]; pintar(); };
          baj.onclick = () => { [orden[i + 1], orden[i]] = [orden[i], orden[i + 1]]; pintar(); };
          fila.append(n, t, sub, baj); cont.appendChild(fila);
        });
        respuesta = { orden: orden.map(o => o.id_opcion) };
      };
      pintar();
      cuerpo.appendChild(cont);
      $('btnEnviar').disabled = false;
    }
    mostrar('vPregunta');
    window.scrollTo(0, 0);
    iniciarReloj();
  }

  function iniciarReloj() {
    detenerReloj();
    const limite = pregunta.tiempo_limite_segundos * 1000;
    const fin = pregunta.servida_en + limite;
    const tick = () => {
      const resta = Math.max(0, fin - ahoraServidor());
      const pct = (resta / limite) * 100;
      $('pTemp').firstElementChild.style.width = pct + '%';
      $('pTemp').className = 'temporizador' + (pct < 20 ? ' critico' : pct < 50 ? ' alerta' : '');
      $('pReloj').textContent = `${Math.ceil(resta / 1000)} s`;
      const rl = sesionInfo && sesionInfo.reloj;
      const chip = $('pGlobal');
      if (rl && rl.fin_ms && rl.cronometro === 'restante') {
        const t = Math.max(0, Math.round((rl.fin_ms - ahoraServidor()) / 1000));
        chip.textContent = `⏳ ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
        chip.classList.remove('oculto');
      } else chip.classList.add('oculto');
      if (resta <= 0) { detenerReloj(); enviar(true); }
    };
    tick();
    intervalo = setInterval(tick, 250);
  }
  function detenerReloj() { clearInterval(intervalo); intervalo = null; }

  $('btnEnviar').addEventListener('click', () => enviar(false));

  function enviar(porTiempo) {
    if (enviando || !pregunta) return;
    enviando = true;
    detenerReloj();
    $('btnEnviar').disabled = true;
    const datos = { id_pregunta: pregunta.id_pregunta, respuesta: porTiempo && !respuesta ? null : respuesta };
    socket.emit('responder', datos, r => {
      if (!r.ok) {
        // Ya respondida (p. ej. tras reconexión): continuar con la siguiente.
        enviando = false;
        return siguiente();
      }
      mostrarRetro(r.resultado, porTiempo && !respuesta);
    });
  }

  // ---------- 5. Retroalimentación inmediata ----------
  function mostrarRetro(r, agotado) {
    const caja = $('rCaja');
    if (r.sin_retro) {
      // Sin retroalimentación inmediata (o encuesta): solo se confirma que quedó registrada.
      caja.className = 'retro neutra';
      $('rIcono').textContent = agotado ? '⏱' : '✔';
      $('rTitulo').textContent = agotado ? 'Se agotó el tiempo' : 'Respuesta registrada';
      $('rPuntos').textContent = '';
      $('rSolucion').innerHTML = '';
      $('rSolucion').classList.add('oculto');
      $('rProgreso').textContent = `Has respondido ${r.progreso.contestadas} de ${r.progreso.total} preguntas.`;
      $('btnSiguiente').textContent = r.final ? 'Terminar' : 'Siguiente pregunta';
      mostrar('vRetro');
      window.scrollTo(0, 0);
      return;
    }
    $('rSolucion').classList.remove('oculto');
    const parcial = !r.correcta && r.fraccion > 0;
    caja.className = 'retro ' + (r.correcta ? 'bien' : parcial ? 'parcial' : 'mal');
    $('rIcono').textContent = r.correcta ? '✔' : parcial ? '◐' : agotado || r.fuera_de_tiempo ? '⏱' : '✘';
    $('rTitulo').textContent = r.correcta ? '¡Correcto!' : parcial ? 'Parcialmente correcto' : agotado || r.fuera_de_tiempo ? 'Se agotó el tiempo' : 'Incorrecto';
    $('rPuntos').textContent = `+${r.puntaje} punto${r.puntaje === 1 ? '' : 's'} · ${(r.tiempo_utilizado / 1000).toFixed(1)} s`;
    const sol = $('rSolucion');
    sol.innerHTML = '';
    const h = document.createElement('b'); h.textContent = 'Respuesta correcta:'; sol.appendChild(h);
    const s = r.solucion;
    if (s.correctas) { const p = document.createElement('div'); p.textContent = s.correctas.join(', '); sol.appendChild(p); }
    if (s.pares) { const ul = document.createElement('ul'); s.pares.forEach(([a, b]) => { const li = document.createElement('li'); li.textContent = `${a} → ${b}`; ul.appendChild(li); }); sol.appendChild(ul); }
    if (s.orden) { const ol = document.createElement('ol'); s.orden.forEach(t => { const li = document.createElement('li'); li.textContent = t; ol.appendChild(li); }); sol.appendChild(ol); }
    if (r.retroalimentacion) { const p = document.createElement('p'); p.style.margin = '10px 0 0'; p.textContent = r.retroalimentacion; sol.appendChild(p); }
    $('rProgreso').textContent = `Has respondido ${r.progreso.contestadas} de ${r.progreso.total} preguntas.`;
    $('btnSiguiente').textContent = r.final ? 'Ver mi resultado' : 'Siguiente pregunta';
    mostrar('vRetro');
    window.scrollTo(0, 0);
  }
  $('btnSiguiente').addEventListener('click', () => { pregunta = null; siguiente(); });

  // ---------- 6. Resultado final ----------
  // Solo se muestra lo que el docente habilitó; el servidor no envía datos de otros alumnos si no está permitido.
  function mostrarFinal(res) {
    detenerReloj();
    pregunta = null;
    res = res || {};
    const enc = res.tipo_actividad === 'encuesta' || (sesionInfo && sesionInfo.tipo_actividad === 'encuesta');
    const conCalif = res.calificacion_final != null;
    $('fBloqueCalif').classList.toggle('oculto', !conCalif);
    $('fBloqueListo').classList.toggle('oculto', conCalif);
    if (conCalif) {
      $('fCalif').textContent = Number(res.calificacion_final).toFixed(1);
      $('fEscala').textContent = `de ${res.escala || 10}` + (res.total_preguntas ? ` · ${res.numero_aciertos} de ${res.total_preguntas} aciertos` : '');
    } else {
      $('fListoTitulo').textContent = enc ? '¡Gracias por responder!' : '¡Terminaste!';
    }
    pintarConteo(res.conteo);

    const conRank = Array.isArray(res.top);
    $('fBloqueRanking').classList.toggle('oculto', !conRank);
    if (conRank) {
      $('fPos').innerHTML = '';
      if (res.posicion) { const b = document.createElement('b'); b.textContent = `lugar ${res.posicion} de ${res.de}`; $('fPos').append('Quedaste en ', b, '.'); }
      const ol = $('fRanking'); ol.innerHTML = '';
      res.top.forEach(t => {
        const li = document.createElement('li');
        if (t.yo) li.className = 'yo';
        const pos = document.createElement('span'); pos.className = 'pos'; pos.textContent = t.posicion;
        const nom = document.createElement('span'); nom.className = 'nom'; nom.textContent = t.nombre_alumno;
        const pts = document.createElement('span'); pts.textContent = Number(t.calificacion_final).toFixed(1);
        li.append(pos, nom, pts); ol.appendChild(li);
      });
    }

    const conEnc = Array.isArray(res.resultados_encuesta);
    $('fBloqueEncuesta').classList.toggle('oculto', !conEnc);
    if (conEnc) {
      const c = $('fEncuesta'); c.innerHTML = '';
      res.resultados_encuesta.forEach(q => {
        const bloque = document.createElement('div'); bloque.style.marginBottom = '14px';
        const t = document.createElement('b'); t.textContent = `${q.numero}. ${q.texto}`; bloque.appendChild(t);
        q.opciones.forEach(o => {
          const fila = document.createElement('div'); fila.className = 'barra-enc';
          const tx = document.createElement('span'); tx.className = 'txt'; tx.textContent = o.texto;
          const barra = document.createElement('div'); barra.className = 'barra-prog';
          const relleno = document.createElement('div'); relleno.style.width = o.pct + '%'; barra.appendChild(relleno);
          const n = document.createElement('span'); n.className = 'n'; n.textContent = `${o.pct}%`;
          fila.append(tx, barra, n); bloque.appendChild(fila);
        });
        c.appendChild(bloque);
      });
    }

    $('fNota').textContent = !conCalif && !enc && res.terminado === false
      ? 'Tus resultados estarán listos cuando el docente cierre la sesión.'
      : 'Tus respuestas quedaron registradas. Ya puedes cerrar esta página.';
    mostrar('vFinal');
  }

  // Entrada por QR: /?pin=123456
  const pinUrl = new URLSearchParams(location.search).get('pin');
  if (pinUrl) { $('pin').value = pinUrl; validarPin(pinUrl); } else { mostrar('vPin'); }
})();
