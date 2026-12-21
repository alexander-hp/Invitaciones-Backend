# Velisse staging: despliegue inicial en Lightsail

## API

- Release `04bd1bd`, imagen `velisse-api:04bd1bd` compilada en el servidor
  desde el codigo versionado. `npm ci --omit=dev`: 0 vulnerabilidades.
- Proyecto Compose `velisse-staging` en `/opt/velisse/releases/backend-04bd1bd`.
  Puerto interno 4000 y publicado exclusivamente en `127.0.0.1:4001`.
- MongoDB Atlas: usuario `velisse_staging_app` con rol `readWrite` solo en
  `velisse_staging`. URI y JWT propio guardados en
  `/opt/velisse/secrets/staging.env` con permisos 0600, fuera de Git.
- Stripe Live, correo, Google, Facebook y WhatsApp no estan habilitados.
  El endpoint publico de produccion sigue en mantenimiento.
- `/ready`: 200. Contenedor Docker healthy. Smoke MVP completo: PASS.
  Registro, login, evento, invitacion, publicacion, acceso privado,
  RSVP y actualizacion sin duplicado; permisos por invitado correctos.
- Memoria del contenedor tras smoke: 70.93 MiB, CPU instantanea 0.22%.
  Esto no es una prueba de capacidad bajo carga.

## Acceso

El despliegue usa un archivo de codigo sin `.env`, sesiones, datos de
usuarios ni historial Git. Se verifico la huella ED25519 del host por
la terminal de AWS y se uso una clave temporal desde una IP /32.
Al finalizar se revoco la clave temporal y se restauro el firewall SSH
exclusivamente para la consola de Lightsail.

## OpenWA

- OpenWA 0.1.6, base `20529b2` con los cambios locales de compatibilidad
  del envio de imagenes y entrypoint; imagen `velisse-openwa:20529b2-patched`.
  No se copiaron sesiones ni bases locales. Compose crea su volumen propio.
- Arranque correcto, `/api/health` 200, `/api/sessions` sin API key 401.
  Puertos publicados solo en loopback; no se monto el socket Docker.
- Memoria con ambos servicios en ejecucion, sin sesion vinculada:
  API 72.46 MiB, OpenWA 109.1 MiB. No extrapolar a sesiones activas.
- Auditoria de runtime `npm audit --omit=dev`: 44 avisos (3 criticos,
  25 altos, 13 moderados, 3 bajos). Tres paquetes criticos: `cross-spawn`,
  `proxy-addr` y `tar`. Reporte en `/opt/velisse/openwa-audit.json`.
  OpenWA detenido intencionalmente hasta revisar y corregir estos avisos;
  WhatsApp deshabilitado en la API. No se envio ningun mensaje real.

## Pendiente

Pruebas remotas de carga, S3, SMTP, Stripe Test, OAuth y WhatsApp, usuarios
de produccion y respaldo automatizado. No promover una base de pruebas
como base de clientes ni activar cobros Live antes de las verificaciones.
