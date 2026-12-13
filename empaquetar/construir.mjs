// Construye SEO-ITSZ.exe: un solo ejecutable de Windows que incluye Node.js, el servidor
// y la interfaz. El profesor solo le da doble clic; no necesita instalar nada.
//
// Uso:  node empaquetar/construir.mjs <ruta a node.exe de Windows>
//   El node.exe debe ser de la MISMA versión de Node que ejecuta este script
//   (por ejemplo, el del paquete npm "node-win-x64@<versión>" o el ZIP oficial de nodejs.org).
//
// Pasos: 1) esbuild junta todo el código en un archivo
//        2) se genera el "blob" de Node SEA con la interfaz como recursos incrustados
//        3) se copia node.exe y se inyecta el blob con postject
//        4) se le pone el icono y los datos de versión (resedit)
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SALIDA = path.join(RAIZ, 'dist');
const NODE_EXE = process.argv[2];
const ICONO = path.join(RAIZ, 'imagenes', 'icono-SEO-ITSZ.ico');
const VERSION = JSON.parse(fs.readFileSync(path.join(RAIZ, 'package.json'), 'utf8')).version;

if (!NODE_EXE || !fs.existsSync(NODE_EXE)) {
  console.error('Indica la ruta al node.exe de Windows: node empaquetar/construir.mjs C:\\ruta\\node.exe');
  process.exit(1);
}
fs.rmSync(SALIDA, { recursive: true, force: true });
fs.mkdirSync(SALIDA, { recursive: true });

// 1) Un solo archivo JavaScript con todas las dependencias.
console.log('1/4 Empaquetando el código con esbuild...');
await build({
  entryPoints: [path.join(RAIZ, 'server.js')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: path.join(SALIDA, 'seo-itsz.cjs'),
  external: ['node:sea', 'node:sqlite'],
  legalComments: 'none',
  logLevel: 'warning',
});

// 2) Configuración SEA con la interfaz como recursos incrustados.
console.log('2/4 Generando el blob de Node SEA...');
const { ARCHIVOS_PUBLICOS } = require(path.join(RAIZ, 'src', 'recursos.js'));
const clienteSocket = path.join(path.dirname(require.resolve('socket.io', { paths: [RAIZ] })), '..', 'client-dist', 'socket.io.min.js');
const assets = {};
for (const nombre of ARCHIVOS_PUBLICOS) {
  assets[nombre] = nombre === 'socket.io.min.js' ? clienteSocket : path.join(RAIZ, 'public', nombre);
}
const config = {
  main: path.join(SALIDA, 'seo-itsz.cjs'),
  output: path.join(SALIDA, 'sea-prep.blob'),
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false, // necesario porque el blob se genera en otro sistema operativo
  assets,
};
fs.writeFileSync(path.join(SALIDA, 'sea-config.json'), JSON.stringify(config, null, 2));
execFileSync(process.execPath, ['--experimental-sea-config', path.join(SALIDA, 'sea-config.json')], { stdio: 'inherit' });

// 3) Copia de node.exe e inyección del blob con postject.
console.log('3/4 Inyectando la aplicación en el ejecutable...');
const destino = path.join(SALIDA, 'SEO-ITSZ.exe');
fs.copyFileSync(NODE_EXE, destino);
const postject = require.resolve('postject/dist/cli.js', { paths: [RAIZ] });
execFileSync(process.execPath, [postject, destino, 'NODE_SEA_BLOB', path.join(SALIDA, 'sea-prep.blob'),
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'], { stdio: 'inherit' });

// 4) Icono y datos de versión propios (resedit conserva el recurso NODE_SEA_BLOB).
console.log('4/4 Aplicando icono y datos de versión...');
const ResEdit = await import('resedit');
const PELibrary = await import('pe-library');
const exe = PELibrary.NtExecutable.from(fs.readFileSync(destino), { ignoreCert: true });
const res = PELibrary.NtExecutableResource.from(exe);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync(ICONO));
const grupos = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const idGrupo = grupos.length ? grupos[0].id : 1;
const idioma = grupos.length ? grupos[0].lang : 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, idGrupo, idioma, ico.icons.map(i => i.data));
const vers = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
const v = vers.length ? vers[0] : ResEdit.Resource.VersionInfo.createEmpty();
const [ma, mi, pa] = VERSION.split('.').map(Number);
v.setFileVersion(ma, mi, pa, 0, 1033);
v.setProductVersion(ma, mi, pa, 0, 1033);
const textos = {
  ProductName: 'SEO-ITSZ',
  FileDescription: 'SEO-ITSZ - Sistema de Evaluación Offline',
  CompanyName: 'Héctor Ramiro Molina',
  LegalCopyright: 'Héctor Ramiro Molina. Incluye Node.js (MIT, OpenJS Foundation).',
  OriginalFilename: 'SEO-ITSZ.exe',
  InternalName: 'SEO-ITSZ',
  FileVersion: VERSION,
  ProductVersion: VERSION,
};
for (const t of v.getAllLanguagesForStringValues()) v.setStringValues(t, textos);
v.outputToResourceEntries(res.entries);
res.outputResource(exe);
fs.writeFileSync(destino, Buffer.from(exe.generate()));

for (const f of ['seo-itsz.cjs', 'sea-prep.blob', 'sea-config.json']) fs.rmSync(path.join(SALIDA, f));
fs.copyFileSync(path.join(RAIZ, 'empaquetar', 'LEEME.txt'), path.join(SALIDA, 'LEEME.txt'));
console.log(`\nListo: ${destino} (${(fs.statSync(destino).size / 1e6).toFixed(1)} MB)`);
