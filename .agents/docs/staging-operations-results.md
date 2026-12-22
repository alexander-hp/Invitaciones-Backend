# Staging: OpenWA, correo y recuperacion (2026-12-22 UTC)

## OpenWA

- Dashboard: https://openwa-velisse.kyndrasoft.com/. DNS A en GoDaddy a la
  instancia existente, certificado TLS emitido por Caddy. Build del dashboard
  desde `5956b5c` con SHA256 del tar.gz
  `8e235e20227d55cd9ff40988929115568ad998196e0a48bcc3574aed400f10d5`.
- Archivos estaticos en `/srv/velisse-openwa-dashboard`, root:root; no se
  ampliaron permisos de `/opt/velisse`. El acceso por IP de operador se limita
  en Caddy, la API y Socket.IO siguen en loopback 2785. HTTP 200 para dashboard
  y ruta /sessions desde IP permitida, 401 para API sin clave y 403 externa.
- Login por API key, no por usuario/password. Clave de operador exclusiva y
  limitada a sesion QA, guardada 0600 en el volumen OpenWA. Para recuperarla
  personalmente por SSH de consola, ejecutar:
  `sudo docker exec velisse-staging-openwa-1 cat /app/data/.dashboard-operator-key`.
  No copiar al repo, a logs ni compartir la clave maestra. Validacion de rol
  operator correcta; ruta administrativa de claves devuelve 401.
- Abrir Sessions, usar `velisse-staging-qa`, iniciar, abrir QR; desde WhatsApp
  Dispositivos vinculados > Vincular dispositivo. No se vinculo el telefono por
  solicitud del responsable; la sesion queda desconectada, API OpenWA healthy.
  WhatsApp sigue deshabilitado en Velisse hasta probar texto y pase PNG reales.
- Si cambia la IP del operador, actualizar el bloque `remote_ip` del panel y
  los tres gates de CloudFront. No publicar el puerto 2785.

## Google y Meta

- Sesion real del responsable en el editor de staging; comprobado en MongoDB
  que la cuenta tiene `socialAccounts.provider=google` (solo se consulto el
  booleano, sin tokens ni datos de perfil adicionales).
- Meta guardo la URL de privacidad por separado. Eliminacion de datos sigue
  rechazada con `Data deletion instructions URL should represent a valid URL`.
  Ambas rutas HTTPS 200. Icono pendiente de confirmar; no se publico Facebook.

## Amazon SES

- Identidad `mail.velisse.kyndrasoft.com` verificada en us-east-1, Easy DKIM
  RSA 2048 SUCCESS, tres CNAME y TXT DMARC p=none agregados a GoDaddy. No se
  cambio MX ni SPF del dominio raiz. Remitente previsto
  `invitaciones@mail.velisse.kyndrasoft.com`, Reply-To `soporte@kyndrasoft.com`.
- ImprovMX alias soporte hacia el Gmail del responsable creado (2 de 25 alias);
  se solicito verificacion de SES a ese destinatario. Falta que confirme el
  enlace recibido. SES sigue sandbox: 200 mensajes/24h, 1/s.
- Envio SES API al simulador aceptado; SMTP TLS 465 autenticado desde Lightsail
  y envio al simulador aceptado. Usuario IAM `velisse-staging-ses-smtp`,
  permiso SendRawEmail restringido al remitente y dos destinatarios de prueba.
  Credencial protegida por systemd-creds con clave de host, archivo 0600
  `/opt/velisse/secrets/ses-staging.cred`, sin persistencia SMTP en texto plano.
  La clave de host reside en el mismo servidor; para produccion considerar
  almacenamiento de secretos separado y rotacion. No se uso Gmail personal
  como SMTP ni se accedio a su bandeja.
- Backend permite `EMAIL_REPLY_TO` y `SMTP_REQUIRE_TLS` opcionales; test local
  confirma que Reply-To explicito del formulario de contacto se conserva.
  Mailpit permanece activo hasta verificar destinatario y solicitar salida de
  sandbox. Pendiente: handling de rebotes/quejas, opt-in y autorizacion de SES
  antes de envios reales. Gmail puede recibir y reenviar por el alias; si se
  quiere enviar respuestas con identidad de marca, habilitar Send mail as con
  un SMTP separado tras verificar la direccion, sin exponer credenciales.

## Respaldo y recuperacion

- Atlas staging MongoDB 8.0.40; `mongodump` usando imagen mongo:8.0 fijada por
  digest. Guarda un archivo comprimido cifrado GPG AES256, permisos 0600.
  La URI no se imprime y el archivo de configuracion temporal se elimina.
- Archivo verificado:
  `/opt/velisse/backups/staging-20261221T235834Z.archive.gz.gpg` (27712 bytes).
  Clave en `/opt/velisse/secrets/backup-encryption.key`, 0600. No descargar
  datos personales ni copiar claves a Git. Los cuatro intentos anteriores no
  estan certificados como restaurables; conservar hasta autorizar limpieza.
- Restore en contenedor MongoDB sin red, sin puerto, volumen temporal separado;
  27 colecciones con conteos exactos, marcador BSON comprobado y reconstruccion
  de indices sin error. Contenedor/volumen temporal retirado, cero marcadores
  QA en Atlas. API original permanece healthy. Script `deploy/run-staging-recovery.sh`
  solo para staging; requiere copiar scripts auxiliares a `/opt/velisse`.
- Para produccion falta versionar/automatizar backups fuera de la instancia,
  guardar clave de recuperacion aparte y probar restauracion desde copia remota.
  No declarar tolerancia ante perdida completa de Lightsail con este respaldo.

## Stripe y operacion

- Auditoria del servidor Test: 19 productos, 21 precios, webhook y portal
  correctos. Tests locales `test:hardening`, `test:release-config` y
  `testEmailReplyTo.js` pasaron. Cuenta Live Velisse muestra Activar productos
  pendiente; claves API bloqueadas. No se realizaron cargos reales ni se
  modifico el modo Test del servidor.
- Alarmas: CPU y estado de instancia OK, reserva CPU (burst <=20%) ALARM.
  OpenWA desconectado consume ~87 MiB, API ~123 MiB, ambos casi sin CPU al
  terminar; RAM disponible ~2945 MiB. Dejar recuperar burst y medir con una
  sesion conectada antes de incrementar carga. El plan no se amplio.
