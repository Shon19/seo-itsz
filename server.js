// Punto de entrada: node server.js, doble clic en iniciar.bat o en SEO-ITSZ.exe
const { exec } = require('child_process');
const { crearApp } = require('./src/app');
const { ipsLocales } = require('./src/red');
const { empaquetado, carpetaDatos } = require('./src/recursos');

const PUERTO = Number(process.env.PORT) || 8080;

if (process.platform === 'win32') process.title = 'SEO-ITSZ — Sistema de Evaluación Offline';

// En el .exe, si algo falla la ventana no se cierra de golpe: espera a que el usuario lea el mensaje.
function salirConError(msg) {
  console.error('\n  ✗ ' + msg + '\n');
  if (empaquetado && process.stdin.isTTY) {
    console.error('  Presiona Enter para cerrar esta ventana...');
    process.stdin.resume();
    process.stdin.once('data', () => process.exit(1));
  } else {
    process.exit(1);
  }
}

let server = null;
try {
  ({ server } = crearApp({ puerto: PUERTO }));
} catch (e) {
  salirConError(`No se pudo iniciar: ${e.message}`);
}

if (server) server.listen(PUERTO, '0.0.0.0', () => {
  const ips = ipsLocales();
  console.log('\n  SEO-ITSZ · Sistema de Evaluación Offline — servidor local en ejecución\n');
  console.log(`  Panel docente (en esta laptop):  http://localhost:${PUERTO}/docente`);
  if (ips.length) {
    console.log('  Direcciones para los alumnos (misma red Wi-Fi):');
    ips.forEach((i, k) => console.log(`     http://${i.ip}:${PUERTO}    (${i.interfaz})${i.virtual ? '  [virtual, no usar]' : k === 0 ? '  <- usada en el QR' : ''}`));
  } else {
    console.log('  ⚠ No se detectó ninguna red. Conecta la laptop al router del aula.');
  }
  console.log(`\n  Datos guardados en: ${carpetaDatos()}`);
  console.log('  Usuario inicial: docente   Contraseña: docente123  (cámbiala en el panel)');
  console.log('  Para detener el sistema, cierra esta ventana.\n');

  // Al usar el .exe, abre el panel docente en el navegador predeterminado.
  if (empaquetado && process.platform === 'win32' && !process.env.SEO_NO_NAVEGADOR) {
    exec(`start "" "http://localhost:${PUERTO}/docente"`);
  }
});

if (server) server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    salirConError(`El puerto ${PUERTO} ya está en uso. ¿El sistema ya está abierto en otra ventana? Ciérrala e intenta de nuevo.`);
  } else {
    salirConError(e.message);
  }
});
