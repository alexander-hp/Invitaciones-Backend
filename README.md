# Invitaciones Backend Express

API Node.js + Express para invitaciones digitales interactivas.

## Inicio
```bash
npm install
copy .env.example .env
npm run dev
```

API: `http://localhost:4000/api`
Health: `http://localhost:4000/health`

## Variables principales
- `MONGODB_URI`
- `JWT_SECRET`
- `CLIENT_URL`
- `PUBLIC_BASE_URL`
- `AWS_S3_BUCKET`, `AWS_REGION`
- `UNSPLASH_ACCESS_KEY` (opcional, habilita la búsqueda de fotos web en el editor visual)
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`
- Stripe Price IDs: `STRIPE_PRICE_EVENT_12M`, `STRIPE_PRICE_EXTERNAL_DASHBOARD_12M`, `STRIPE_PRICE_PLANNER_PRO_MONTHLY`, `STRIPE_PRICE_PLANNER_PRO_YEARLY`
- WhatsApp:
  - `WHATSAPP_PROVIDER=openwa`
  - `WHATSAPP_FALLBACK_PROVIDER=meta`
  - `WHATSAPP_OPENWA_TIMEOUT_MS`
  - `OPENWA_BASE_URL`, `OPENWA_API_KEY`, `OPENWA_SESSION_ID`
  - `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`
- SMTP/Nodemailer:
  - `EMAIL_FROM`
  - `EMAIL_TO`
  - `SMTP_SERVICE` o `SMTP_HOST`
  - `SMTP_PORT`
  - `SMTP_SECURE`
  - `SMTP_USER`
  - `SMTP_PASS`

Para Gmail usa app password, no la contraseña normal. El backend tambien soporta los alias legacy `emailAddress` y `emailPssw`.

## Endpoints MVP
- `POST /api/auth/register`
- `POST /api/auth/login`
- `GET/POST/PATCH /api/events`
- `GET/POST/PATCH /api/invitations`
- `GET /api/invitations/public/:slug`
- `POST /api/rsvps/public/:slug`
- `GET/POST /api/guests`
- `POST /api/guests/import`
- `GET /api/dashboard/summary`
- `POST /api/assets/upload-url`
- `POST /api/payments/checkout`
- `POST /api/contact`

## Stripe test local

Modelo comercial actual:

- `Free Demo`: aplica por evento no pagado.
- `Evento Individual`: pago unico por evento, dura 12 meses y cubre todas sus invitaciones.
- `Dashboard Externo`: pago unico por evento externo, dura 12 meses y no requiere invitacion publica propia.
- `Planner Pro`: suscripcion mensual o anual para toda la cuenta.

La app recibe webhooks de Stripe en la ruta raw:

```bash
http://localhost:4000/webhook
```

En PowerShell, si `stripe` falla por ExecutionPolicy, usa `cmd.exe /c stripe ...`.

Validar sesion CLI:

```bash
cmd.exe /c stripe whoami --project-name velisse-sandbox
```

Escuchar webhooks locales:

```bash
cmd.exe /c stripe listen --project-name velisse-sandbox --forward-to localhost:4000/webhook
```

El secret que imprime `stripe listen` debe coincidir con `STRIPE_WEBHOOK_SECRET`.

Prueba automatizada de checkout + webhook firmado:

```bash
npm run test:stripe
```

Requisitos: Mongo local activo, backend corriendo en `http://localhost:4000`, `STRIPE_SECRET_KEY=sk_test_...` y `STRIPE_WEBHOOK_SECRET=whsec_...`.

Portal de facturacion: `npm run configure:stripe:test-portal` crea o recupera
una configuracion en Velisse Test (no Live). Configura el ID devuelto en
`STRIPE_BILLING_PORTAL_CONFIGURATION_ID` y reinicia el backend. El portal
permite consultar facturas, cambiar tarjeta y cancelar al fin del periodo;
no permite cambiar de plan. La configuracion se valida en cada apertura.

## Verificacion antes de desplegar

- `npm run audit:release -- --staging`: valida la configuracion del entorno
  de staging (Stripe Test); `npm run audit:release` exige Stripe Live.
  No imprime secretos ni modifica servicios.
- `npm run audit:stripe`: consulta cuenta, catalogo, portal y webhook HTTPS.
  Un listener CLI local no sustituye un endpoint registrado de staging/prod.
- `npm run test:hardening` y `npm run test:visual-persistence`: regresiones
  con Mongo temporal. No ejecutar simulaciones con datos de produccion.
- Configura `OPENWA_WEBHOOK_SECRET` y envia el mismo valor como encabezado
  `X-Webhook-Token` en callbacks OpenWA. Meta requiere `WHATSAPP_APP_SECRET`
  para validar sus firmas. Sin estos secretos, los callbacks de produccion
  se rechazan; no afectan al envio manual de WhatsApp.
- En produccion, los registros HTTP JSON incluyen `requestId`, metodo,
  patron de ruta, estado y duracion; no incluyen query strings ni tokens.
  Configura alertas de 5xx, p95/p99, /ready y memoria en el proveedor de logs.
  Conserva `X-Request-Id` para diagnosticar errores.

Estas auditorias no reemplazan pruebas de restauracion de respaldos, entrega
real de correo/WhatsApp, OAuth, acceso y borrado de archivos de staging,
pruebas de carga sostenida ni una prueba de rollback del despliegue.

Migrar eventos/usuarios legacy:

```bash
npm run migrate:commercial-plans
```

## Docker local
```bash
docker compose up --build
```
