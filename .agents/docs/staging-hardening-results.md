# Staging: hardening de OpenWA, frontend y Stripe Test

## OpenWA

- Rama `codex/openwa-production-hardening`, commits `d2a9f34`, `d8fcab4`, `5956b5c`.
- Auditoria npm de dependencias de produccion: de 44 alertas a 0. Las dependencias
  de desarrollo aun reportan 31 avisos y no se incluyen en la imagen final.
- 113 pruebas en 9 suites correctas. Build Node 22.24, compatibilidad con
  Puppeteer 26, WhatsApp-web.js 1.34.8, SQLite y Archiver 8.
- La imagen `velisse-openwa:5956b5c` paso en Lightsail el test de runtime:
  SQLite, importacion/exportacion de archivos, Chromium y carga de WhatsApp.
  La clave de administracion no se imprime y el archivo nuevo tiene modo 0600.
- El proyecto Compose `velisse-staging` utiliza un volumen nuevo mediante
  `/opt/velisse/compose.openwa-staging.yml`. El volumen previo se conserva.
- QR generado en una prueba con un perfil aislado, sin vincular telefono. La
  sesion administrada por la API de OpenWA todavia agota 90 segundos al iniciar.
  El servicio de WhatsApp del backend permanece deshabilitado. No se enviaron
  mensajes reales ni se vinculo una cuenta. Se detuvo OpenWA hasta resolverlo;
  la API sigue healthy. No declarar listo para produccion.

## Frontend

- Angular commit `4e78e33`: build de produccion correcto, 7.57 MB iniciales,
  transferencia estimada 1.05 MB. 46 casos de routing CloudFront correctos.
- Artefacto de 195 MiB en `/opt/velisse/releases/frontend-4e78e33`, servido
  desde `/srv/velisse-staging` con Caddy exclusivamente en `127.0.0.1:8088`.
  Rutas raiz, login, editor visual, runtime-config y API devuelven 200; asset
  inexistente devuelve 404. La pasarela publica devuelve 503 excepto health y
  el webhook Test firmado. No se modifico el sitio legal.
- El archivo comprimido de frontend tambien se encuentra en
  `/opt/velisse/frontend-4e78e33.tar.gz`. La transferencia a AWS CloudShell no
  termino; falta desplegar a un bucket privado y CloudFront con acceso restringido.

## Stripe Test

- Cuenta Velisse Test, 19 productos y 21 precios correctos, portal seguro.
- Endpoint exclusivo `https://api-velisse.kyndrasoft.com/webhook/stripe-staging`,
  configurado con 8 eventos en Test. Caddy reescribe solo POST a `/webhook`.
  El resto del gateway sigue en mantenimiento. Secretos fuera de Git con 0600.
- Auditoria de Stripe desde el servidor: webhookReady y billingPortalReady true.
- Firma invalida 400, Checkout impago no activa plan, expira correctamente.
  Entrega real `checkout.session.expired` 200.
- Checkout real con tarjeta ficticia de Stripe por MXN 249, plan Signature
  activado correctamente; entrega real `checkout.session.completed` 200.
  La URL de retorno apunta al sitio legal y aun no funciona como SPA: pendiente
  ajustar frontend URL a staging y validar flujo completo desde navegador.
- No se habilito Stripe Live ni se realizaron cargos reales.

## Almacenamiento y correo

- Desde desarrollo, bucket existente `kyndrasoft-invitaciones`: HeadBucket,
  PUT, GET con comparacion de bytes y DELETE del objeto temporal correctos.
  SMTP Gmail verify correcto (no se envio correo). Falta configurar credenciales
  exclusivas de staging y comprobar subida desde navegador, CORS, entrega real
  y politicas de almacenamiento. No se copiaron claves de S3 ni SMTP al servidor.

## Carga remota corta

Script `scripts/probeStaging.cjs`, ejecutado dentro del contenedor API de
Lightsail antes de activar Stripe Test. Tres eventos, 450 invitados, diseno de
100 capas por invitacion; Mongo Atlas staging, limites de produccion activos,
sin proveedores externos. Solicitudes en lotes espaciados de un segundo.

Para repetir, copiar el script a `/app/scripts/probeStaging.cjs` en un
contenedor de prueba con base `velisse_staging` y proveedores deshabilitados;
ejecutar `node /app/scripts/probeStaging.cjs`. Rechaza Stripe habilitado.

| Concurrencia | Solicitudes | Duracion s | p95 ms | p99 ms | Errores |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 40 | 20 | 136 | 200 | 0 |
| 5 | 150 | 30 | 67 | 90 | 0 |
| 10 | 200 | 20 | 191 | 320 | 0 |

Limpieza de todos los IDs de fixtures propios confirmada. No extrapolar TPS ni
SLO p99 de esta prueba de 70 segundos, limitada a 10 peticiones por segundo.
Falta carga de 30-60 minutos con escrituras, navegadores y trafico distribuido,
alertas y rollback; verificar OAuth y acceso real por CloudFront.

Acceso administrativo temporal revocado: clave eliminada y firewall SSH
restaurado a acceso exclusivo desde la consola de Lightsail.
