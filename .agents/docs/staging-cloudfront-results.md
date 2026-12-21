# Frontend de staging en S3 y CloudFront

## Infraestructura verificada

- URL de pruebas: `https://d3rcpqu85e5dwp.cloudfront.net`.
- Distribucion `E6Y3O3H11SY4D`, estado Deployed, PriceClass_100, IPv6
  deshabilitado para que la lista de acceso IPv4 sea inequivoca. No se contrato
  otro servidor ni un plan mensual adicional; se aplican tarifas por uso de AWS.
- Bucket `kyndrasoft-velisse-staging-web`, us-east-1, versionado activo,
  BucketOwnerEnforced y cuatro bloqueos de acceso publico activos. PolicyStatus
  IsPublic False. OAC `EAH3JGEOY6EX9` con firma SigV4 siempre; GetObject limitado
  al prefijo releases y ARN de esta distribucion.
- Release frontend `4e78e33` (231 objetos), publicada en `releases/4e78e33/`.
  SHA256 del tar.gz verificado antes de extraer: `ccb0038eb926c66bc874872a3dcd4f67605aafe904fd3821e0bf45e7d0b6d220`.
  Se elimino la version exacta del archivo comprimido de transporte.
- Funciones `velisse-staging-static` y `velisse-staging-api` en LIVE; comparan
  la IP del viewer con una sola IP autorizada. Si cambia la IP del operador,
  actualizar y probar ambas funciones antes de publicar la nueva version.
  El generador y test estan en frontend `deploy/cloudfront-staging-functions.cjs`
  y `deploy/test-cloudfront-staging.cjs`. No guardar credenciales en Git.
- Comportamientos `/api` y `/api/*`: todos los metodos, cache deshabilitado,
  Managed-AllViewerExceptHostHeader, HTTPS al origen Lightsail. El comportamiento
  estatico usa cache deshabilitado durante las pruebas. El origen agrega una
  cabecera privada validada por Caddy, que se elimina antes de llegar a Express.
  El acceso directo a la API sigue en mantenimiento 503. El webhook Test queda
  accesible exclusivamente en su ruta POST y valida las firmas de Stripe.
- Se actualizaron CLIENT_URL, FRONTEND_URL, PUBLIC_BASE_URL y API_PUBLIC_BASE_URL
  de staging, sin tocar credenciales Live ni el sitio legal de produccion.
  Respaldos en `/opt/velisse/Caddyfile.before-cloudfront` y
  `/opt/velisse/secrets/staging.env.before-cloudfront`. Configuracion activa
  `/etc/caddy/Caddyfile` con permisos 0640; el valor privado no va en este reporte.

## Pruebas del 21 de diciembre de 2026

| Caso | Resultado |
| --- | --- |
| URL raiz, login, ruta profunda de editor visual, retorno Stripe | HTTP 200 desde IP permitida |
| Configuracion runtime y API social/providers | HTTP 200 |
| Asset inexistente y acceso no firmado a S3 | HTTP 403, sin fallback incorrecto |
| IP externa (CloudShell), raiz/login/API | HTTP 403 en los tres casos |
| API directa y webhook sin firma | 503 y 400 respectivamente |
| Registro, login, evento, invitacion, publicacion, acceso privado y RSVP | Smoke MVP PASS a traves de CloudFront |
| Checkout Signature MXN 249 en Stripe Test | Pago confirmado; retorno real a /new/plan, plan activo visible |

La sesion QA se creo solo en staging con datos sinteticos. No se realizo un
cobro real. Continuan pendientes las pruebas de CloudFront con usuarios de
distintas redes y el cambio a cache segura de assets versionados en produccion.

## Pendientes

- OAuth Google/Facebook: endpoint devuelve ambos IDs vacios en staging.
- El bucket multimedia anterior tiene politica publica y los cuatro bloqueos
  deshabilitados; no cambiarlo en caliente porque puede romper invitaciones
  existentes. Separar media de staging, diseñar acceso publico/autorizado segun
  tipo de archivo, probar CORS y permisos de subida y borrado.
- SMTP de staging y entrega real, OpenWA (no vinculado y detenido), carga
  sostenida, alarmas, recuperacion, Stripe Live y aprobacion de lanzamiento.
