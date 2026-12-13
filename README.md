# SEO-ITSZ · Sistema de Evaluación Offline en el aula

Sistema para aplicar exámenes, prácticas y encuestas en el salón **sin necesidad de internet**: la laptop del docente funciona como servidor y los alumnos responden desde el navegador de su celular conectados a la red Wi-Fi local. Cada alumno recibe **retroalimentación inmediata** y el docente ve el avance en tiempo real.

> **Estado:** en fase de pruebas (versión 1.2.2). Proyecto desarrollado en mi **servicio social** en el Instituto Tecnológico Superior de Zacapoaxtla (ITSZ).

**Tecnologías:** Node.js · Express · Socket.IO (WebSockets) · SQLite (`node:sqlite`) · HTML/CSS/JavaScript (PWA) · ExcelJS · QR

## Capturas

| Panel del docente | Sesión con PIN y QR |
|---|---|
| ![Editor de preguntas](docs/capturas/editor_preguntas.png) | ![PIN y QR de acceso](docs/capturas/sesion_pin_qr.png) |

**Monitoreo en tiempo real** (alumnos, progreso y desempeño por pregunta):

![Monitoreo en tiempo real](docs/capturas/monitoreo_tiempo_real.png)

| Alumno (celular): pregunta | Alumno: retroalimentación inmediata |
|---|---|
| <img src="docs/capturas/alumno_pregunta.png" width="300"> | <img src="docs/capturas/alumno_retroalimentacion.png" width="300"> |

## Funcionalidades principales

- Cuatro tipos de reactivo: opción múltiple, verdadero/falso, relación y ordenamiento.
- Importación de preguntas en formato de texto AIKEN.
- Sesiones con PIN de 6 dígitos y código QR; sala de espera para los alumnos.
- Aleatorización del orden de preguntas y opciones por alumno (reproducible).
- Calificación automática, modo contrarreloj y control de lo que ve cada alumno.
- Exportación de resultados a CSV y Excel (XLSX).
- Pruebas de caja blanca, funcionales y de estrés (hasta 100 alumnos simulados).

## Detalles técnicos
Sistema de evaluación que funciona **sin internet**. La laptop del docente es el servidor y los alumnos responden desde el navegador de su celular, conectados a la red Wi-Fi local del aula.

- **Servidor:** Node.js + Express + Socket.IO (WebSockets) + SQLite integrado (`node:sqlite`)
- **Cliente del alumno:** PWA en HTML/CSS/JS. No requiere instalación y funciona en Android, iOS y laptops.
- **Panel docente:** CRUD de evaluaciones y preguntas, sesiones con QR/PIN, monitoreo en tiempo real y exportación CSV/XLSX.

## Requisitos

- Node.js 22.5 o superior (usa el módulo SQLite integrado `node:sqlite`; no requiere compilar nada)
- Un router o punto de acceso Wi-Fi (no necesita conexión a internet)

## Instalación (una sola vez, con internet)

```bash
npm install
```

Después de esto, la carpeta completa (incluida `node_modules`) se puede copiar a la laptop del aula y ya no necesita internet.

## Uso

```bash
npm start            # o doble clic en iniciar.bat (Windows)
```

1. Abre `http://localhost:8080/docente` en la laptop. El usuario inicial es `docente` y la contraseña inicial es `docente123`. Se pide cambiarla en el primer ingreso.
2. Crea una evaluación y sus preguntas: opción múltiple, verdadero/falso, relación u ordenamiento.
3. Crea una **sesión**. El sistema genera un PIN de 6 dígitos y un código QR con la IP de la laptop.
4. Los alumnos se conectan al Wi-Fi del aula, escanean el QR (o abren `http://IP:8080` y escriben el PIN) y registran su nombre.
5. Presiona **Iniciar evaluación** y monitorea el avance en tiempo real.
6. Presiona **Finalizar** y descarga los resultados en CSV o Excel.

Variables de entorno opcionales: `PORT` (8080 por defecto), `HOST_IP` (fuerza la IP que aparece en el QR) y `DB_PATH` (ruta de la base de datos).

## Pruebas

```bash
npm test                      # 23 pruebas de caja blanca (calificación y aleatorización)
npm run funcional             # 20 pruebas funcionales de integración (REST + WebSockets)
npm run estres                # carga con 40, 50 y 100 alumnos simulados
node test/estres.js --url http://192.168.1.10:8080 --alumnos 50   # desde otra laptop, en la red real
```

## Estructura

```
server.js              Punto de entrada
src/app.js             API REST, servidor WebSocket, QR y reportes
src/servicio.js        Lógica de negocio (sesiones, motor de evaluación, resultados)
src/calificacion.js    Motor de calificación automática (funciones puras)
src/aleatorio.js       Aleatorización reproducible (Fisher-Yates + mulberry32)
src/db.js              Esquema SQLite según el diagrama ER y datos de ejemplo
src/sqlite.js          Adaptador del módulo node:sqlite (transacciones)
src/reportes.js        Exportador CSV / XLSX
src/red.js             Detección de la IP local
public/                PWA del alumno (index.html) y panel docente (docente.html)
test/                  Pruebas de caja blanca, funcionales y de estrés
datos/                 Base de datos (se crea al iniciar)
```

## Respaldo

Toda la información está en `datos/evaluacion.db`. Para respaldar, copia ese archivo con el servidor detenido.

## Autor

**Héctor Ramiro Molina** · Ingeniería Informática, ITSZ · [github.com/Shon19](https://github.com/Shon19)

Licencia MIT.
