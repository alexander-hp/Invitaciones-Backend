# Lightsail: infraestructura inicial de Velisse

## Estado comprobado

- Instancia `velisse-prod`, AWS us-east-1a, Ubuntu 24.04 LTS x86_64,
  2 vCPU, 4 GB RAM, 80 GB SSD, 4 TB de transferencia del plan dual-stack.
  Plan aprobado: USD 24/mes base, sin balanceador ni snapshots de pago.
- IP estatica `velisse-prod-ip`: `44.218.155.64`, adjunta a la instancia.
- Firewall Lightsail: HTTP 80 (ACME/redireccion), HTTPS 443 IPv4,
  SSH 22 solo desde el cliente de consola de Lightsail. Puertos de API,
  MongoDB y OpenWA no publicados en Internet.
- DNS GoDaddy: registro A `api-velisse.kyndrasoft.com` hacia IP estatica.
  No se modifico el dominio del frontend ni las paginas legales.
- Ubuntu actualizado, unattended-upgrades habilitado, Docker 29.1.3,
  Compose 2.40.3 y Caddy 2.6.2 instalados. `/opt/velisse` modo 0750.
  RAM disponible antes de containers: 3.2 GiB; disco libre 74 GB.
- Certificado HTTPS funciona. El Caddyfile actual responde 200 en `/health`
  con texto que indica explicitamente que solo el gateway esta listo;
  `/ready` y el resto responden 503 hasta instalar la aplicacion.
- Atlas: IP `44.218.155.64/32` activa en proyectos `Velisse-Prod` y
  `Velisse-Staging`, sin permitir otras IPs. Faltan usuarios independientes
  de aplicacion, credenciales y prueba de conexion desde contenedores.

## Despliegue preparado, aun no ejecutado

El archivo `deploy/compose.velisse.yml` usa imagenes versionadas (build
externo o registro privado), containers independientes y logs rotados. No
incluye una base de datos local, socket Docker de OpenWA ni secrets. El
perfil `whatsapp` se activa despues de comprobar la API y la migracion de
la base SQLite de OpenWA; usar nuestra imagen con las correcciones de envio
de imagenes, no sustituirla sin probar compatibilidad.

Configurar un archivo de variables de Compose con `VELISSE_API_IMAGE`,
`VELISSE_API_ENV_FILE` (ruta protegida), `VELISSE_OPENWA_IMAGE` y
`VELISSE_OPENWA_ENV_FILE` (ruta protegida). Establecer `MONGODB_URI` con el
nombre de base correcto y `JWT_SECRET` independiente en cada archivo de la
API. OpenWA genera su clave de administracion al iniciar con una base nueva;
obtenerla de su volumen protegido, crear una clave de integracion con los
permisos necesarios para la sesion y guardarla como `OPENWA_API_KEY` de la
API. No asumir que `API_MASTER_KEY` configura la clave de esta version.
Nunca colocar credenciales en Git o en el
frontend. Dejar `WHATSAPP_PROVIDER=disabled`, Stripe Live sin credenciales
y OAuth no verificado deshabilitado hasta completar pruebas.

`TRUST_PROXY` identifica el gateway de la red Docker; confirmar la IP
real del proxy que recibe Express y la exactitud de `req.ip` antes de
activar trafico. El archivo usa limites iniciales 1400 MiB para API y
1500 MiB para OpenWA, dejando memoria para el SO. Revisar con pruebas de
generacion de pases y mensajes; no garantizar capacidad multi-sesion.

Primero ejecutar staging en la misma maquina, sin prod concurrente durante
la carga. Usar un nombre Compose distinto, base staging y un puerto local
distinto (p. ej. 4001); usar subnet/gateway distintos si hay dos proyectos
en paralelo. Mantener OpenWA apagado durante pruebas de carga sinteticas.
Antes de habilitar el frontend publico, probar `/ready`, `/health`, login,
invitaciones, RSVP, S3, correo, Stripe Test y un mensaje de WhatsApp real
autorizado. Reemplazar mantenimiento de Caddy por reverse proxy a API solo
cuando sus pruebas pasen; conservar Caddyfile previo para rollback.

El servidor es un punto unico de fallo. Medir RAM, CPU, creditos de CPU,
disco, p99 y errores; incrementar recursos o separar OpenWA si hace falta.
Todavia no se ha desplegado la API ni conectado una sesion de WhatsApp.

Validacion local: `docker compose --profile whatsapp config --quiet` con
variables y archivo de entorno sinteticos paso. No es una prueba de carga
ni de funcionamiento de las dos imagenes juntas.
