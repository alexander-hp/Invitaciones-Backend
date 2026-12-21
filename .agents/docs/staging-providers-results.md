# Staging: proveedores y carga sostenida (2026-12-21)

Continuacion de `staging-cloudfront-results.md`. Se mantiene el acceso de staging
restringido por IPv4, la API directa en mantenimiento y Stripe en modo Test.
No se contrato otra instancia ni se activaron pagos Live.

## Archivos multimedia

- Bucket separado `kyndrasoft-velisse-staging-media`, us-east-1, Object Ownership
  BucketOwnerEnforced, cuatro bloqueos publicos y PolicyStatus IsPublic false.
- IAM `velisse-staging-media`, politica `VelisseStagingMediaOnly`, restringida
  al bucket: ListBucket/GetBucketLocation y GetObject/PutObject/DeleteObject.
  Credencial en `/opt/velisse/secrets/media-staging.env` y staging.env; no en Git.
- OAC `E36922BNJLZX5Y` con firma; comportamiento `/media/*` sin cache en
  distribucion de staging. Funcion LIVE `velisse-staging-media` autoriza la
  misma IPv4 que web y API y retira el prefijo `/media`. Al cambiar IP actualizar
  las tres funciones en conjunto. CORS de S3 admite el origen de staging y
  GET, HEAD, PUT. No se altero el bucket anterior.
- Prueba real: API genera URL de subida firmada; OPTIONS 200, PUT PNG 200,
  lectura por CloudFront 200 con bytes iguales, lectura directa S3 403.
  Se borro el objeto temporal utilizando la credencial limitada y se confirmo
  que ya devuelve 403. Una solicitud desde CloudShell, fuera de la IP permitida,
  tambien devolvio 403 en `/media/*`.
- Antes de publicar: definir privacidad por recurso de invitacion, autorizacion
  de descargas privadas, limpieza de recursos y politica de cache en produccion.
  OAC protege el origen, no sustituye permisos por invitado.

## Correo y colaboracion

- Mailpit privado, imagen fijada por digest, limite 128 MiB y 0.25 CPU, sin
  puertos publicados. SMTP interno `velisse-staging-mailpit:1025`, sin TLS ni
  autenticacion dentro de la red aislada. Remitente y destino example.test.
- API genero un correo real de restablecimiento hacia el buzon simulado. El
  enlace apunta a staging, token de un solo uso, contraseña nueva aceptada
  y anterior rechazada. Envio de invitacion de equipo probado tambien: correo
  capturado, cuenta inexistente, alta, usuario incorrecto rechazado con 403,
  colaborador activo con acceso al evento y token consumido.
- `deploy/compose.mailpit-staging.yml` permite reproducir el servicio;
  `scripts/probeStagingMailpit.cjs` y `scripts/probeStagingMember.cjs` son
  pruebas solo staging. No enviar correos reales con Mailpit.
- Pendiente: SMTP saliente dedicado, validacion de entrega real y dominio de
  remitente, SPF/DKIM/DMARC segun proveedor. No se transfirio contraseña de Gmail.

## OpenWA

- Imagen `velisse-openwa:5956b5c`, volumen de staging independiente. Override
  `deploy/compose.openwa-provider.yml`: 1.5 CPU durante el inicio en lugar de
  0.75; argumentos Chromium headless. QR valido obtenido mediante API de
  administracion en una nueva sesion QA. No se registro QR ni clave en Git.
- Contenedor saludable, consumo observado ~467 MiB durante QR. API ~65 MiB y
  Mailpit ~8 MiB. WhatsApp permanece deshabilitado en la aplicacion hasta
  vincular un dispositivo autorizado, comprobar persistencia de la sesion,
  verificar envio de texto y del pase PNG y documentar fallos de entrega.
  El contenedor se detuvo al finalizar para no consumir recursos sin vincular.

## OAuth

- Google: cliente web del proyecto de pruebas con origen HTTPS de CloudFront
  autorizado; endpoint de proveedores devuelve el ID y se muestra el selector
  de cuenta real. Pendiente consentimiento del usuario y verificacion del
  resultado de autenticacion. No se habilito Apple.
- Meta: app Velisse sigue en desarrollo. Ambas paginas legales responden
  200 HTTPS; Meta rechaza aun la URL de eliminacion con `Data deletion
  instructions URL should represent a valid URL`. No se declaro aprobada ni se
  habilito Facebook en la API. Revisar el diagnostico del rastreador y escalar.

## Carga sostenida

`scripts/probeStagingLoad.cjs` genera 3 eventos, 450 invitados y 300 capas,
usa la API real desde su contenedor, alterna 40% lecturas publicas, 20% lista
de invitados, 20% dashboard y 20% RSVP. Los fixtures se eliminan al finalizar.

| Duracion | Solicitudes | Errores | p95 | p99 |
| --- | --- | --- | --- | --- |
| 300 s | 300 | 0 | 50 ms | 87 ms |

Es una prueba de estabilidad a 1 req/s, no un maximo de capacidad, ni mide la
latencia desde el navegador. Antes de lanzar: prueba prolongada con concurrencia
realista, alertas, restauracion de respaldo, politicas de privacidad revisadas,
proveedores reales, Stripe Live y aprobacion explicita de salida.

## Operacion y cierre

- Tres alarmas de Lightsail creadas y verificadas en us-east-1 sobre velisse-prod:
  `velisse-cpu-high` (CPU >=75%, 3 de 3 periodos de 5 min),
  `velisse-burst-low` (capacidad burst <=20%, 3 de 3 periodos de 5 min),
  `velisse-health-failed` (StatusCheckFailed >=1, 2 de 2 periodos de 5 min,
  datos ausentes como fallo). Estado inicial INSUFFICIENT_DATA. Notificaciones
  externas desactivadas: aun no existe contacto regional confirmado.
- API `/health` 200 y Docker healthy, RAM disponible ~3004 MiB, disco raiz 16%
  usado al terminar. Clave SSH temporal revocada y eliminada localmente; regla
  TCP 22 restaurada a Lightsail browser SSH only.
- Pendiente: contacto de alarmas y prueba de notificacion; monitor externo de
  HTTPS; respaldo cifrado con restauracion comprobada en staging; revisar
  actualizaciones de seguridad del sistema antes de publicar.
