# Etapa 4: migraciones, carga mixta, contenedor y Stripe

## Stripe

21 precios del catalogo Velisse Test vinculados en .env local. Se requiere
una clave autorizada de Velisse y su secreto webhook: la autorizacion CLI
expirio. No se hizo un cobro nuevo ni se modifico Stripe Live. El instalador
npm run connect:stripe:test valida los 21 precios y la cuenta antes de
guardar; npm run test:stripe-config pasa con fixtures. La prueba previa en
All Fitness no constituye una prueba de Checkout con productos de Velisse.

## RSVP y respaldo

- Respaldo local antes de migracion:
  backups/velisse-pre-rsvp-20261220-181450.archive.gz (289153 bytes).
  Excluido de Git y Docker; contiene datos personales, restringir acceso.
- Restauracion en base temporal: 1489 documentos, 26 colecciones,
  95 respuestas RSVP, 106 eventos, cero errores de restauracion.
- Migracion local con API pausada: 2 grupos, 3 filas antiguas archivadas
  en rsvp_duplicate_archive. Se conserva la mas reciente de cada grupo,
  datos completos originales y referencias de actividad. La auditoria
  posterior muestra 0 grupos duplicados y 2 indices unicos correctos.

Para otro entorno: realizar backup consistente con escrituras pausadas,
ejecutar npm run migrate:rsvp (diagnostico), revisar conflictos y fijar
RSVP_MIGRATION_CONFIRM_DB al nombre exacto de la base. Ejecutar
npm run migrate:rsvp -- --apply y npm run audit:rsvp. No eliminar ni
publicar el respaldo. Para produccion, utilizar snapshots/backup cifrado
y almacenamiento separado con pruebas de restauracion.

## Carga mixta local

LOAD_SECONDS=60; LOAD_CONCURRENCY=20,50; LOAD_WRITES=true
npm run test:load. Dos minutos, 20 eventos, 3000 invitados, 100 capas por
invitacion. Mezcla: 40% publico, 20% invitados, 20% metricas, 20% RSVP.
Correo simulado, Mongo temporal, limitadores de produccion deshabilitados.

| Concurrencia | Solicitudes | RPS | p95 ms | p99 ms | errores | RSS MB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 20 | 6933 | 115 | 368 | 446 | 0 | 293 |
| 50 | 7590 | 126 | 821 | 927 | 0 | 328 |

14523 solicitudes correctas, 2908 escrituras RSVP, 200 respuestas distintas,
0 grupos duplicados. P99 RSVP a 50 concurrentes: 1218 ms. Falta carga
remota sostenida 30-60 minutos, carga de archivos y flujo de editor.

## Planner y despliegue

Se probaron siete solicitudes simultaneas de creacion: solo tres obtuvieron
cupo Studio del mes. El resto conserva su evento independiente. Bloqueo
por cuenta compartido via Mongo para creacion/asignacion.

Contenedor local construido con Node 22.24.0, Chromium y fuentes; listo
en /ready, genera PNG valido y procesa SIGTERM. Se excluyen secretos y
respaldos del contexto de Docker. No se publico la imagen ni se desplego
en infraestructura remota. Pruebas smoke, hardening, configuracion Stripe,
migracion, WhatsApp y pase PNG correctas.

Dependencias: retirada de node-html-to-image y Resend sin uso directo;
Puppeteer Core explicitamente instalado para pases; CSV, correo y
actualizaciones no disruptivas. npm audit --omit=dev paso de 29 a 5 avisos
(2 criticos en Mongoose/driver Mongo, 1 alto en Zod, 2 moderados en
Express/qs). No declarar listo para produccion hasta resolver y probar
estos cambios mayores. El runtime local 20.11 es antiguo; usar Node 22
para el backend en staging y produccion.

## Pendientes

- Clave Velisse Test, webhook real, checkout con price ID real y portal.
- Catalogo y webhooks Live; no copiar IDs de prueba. Reembolsos, disputas,
  migracion de IDs de cliente de la antigua cuenta, prorrateo.
- Staging remoto, integraciones, OAuth, S3 firmado y OpenWA.
- Carga de larga duracion, alarmas, limitacion distribuida, respaldo
  automatizado y restauracion periodica.
- Actualizar Mongoose/Zod y cubrir todo el esquema de invitaciones con
  pruebas de regresion antes del lanzamiento.
