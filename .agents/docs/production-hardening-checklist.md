# Production hardening / etapa 2

## Comprobaciones realizadas

- Build Angular de produccion: correcto. 8.51 MB iniciales, 1.25 MB estimados de transferencia; queda optimizar el presupuesto de 8 MB y CSS del editor.
- Angular: 171 pruebas correctas en Chrome Headless.
- Backend: `npm run test:hardening`, `npm run smoke:mvp`, `npm run test:integration-guide` y `npm run check`.
- Stripe Test: Signature MXN 249, Checkout real con tarjeta de prueba, verificacion de importe y activacion del evento.
- Stripe Test: Planner Studio MXN 399 mensual, activacion y cancelacion inmediata de la suscripcion de prueba; acceso desactivado. Sin cobros reales.
- Webhook: firma invalida rechazada, estado consultado nuevamente a Stripe, sesion impaga no activa el plan, entregas repetidas no duplican extras.
- Vigencia: Free 30 dias desde creacion; planes de evento segun catalogo; Planner cubre solo eventos asignados y mientras su suscripcion este activa; album independiente seis meses. Las fechas antiguas sin vencimiento explicito se calculan desde activacion o creacion. El vencimiento no elimina datos; el editor privado permanece disponible.
- Album: todas las rutas de subida validan permiso, vigencia, cantidad y bytes; las fotos rechazadas tambien cuentan mientras se conservan. Las pruebas de cuotas usan Mongo temporal y S3 simulado.

## Condiciones antes de desplegar

- Revisar listado de eventos existentes con vigencia antigua o ausente. No extender ni borrar en bloque sin decidir politica comercial.
- Configurar cuenta Stripe de Velisse: el entorno de prueba actual muestra All Fitness. Verificar marca, entidad, moneda, condiciones, metodos de pago y credenciales Live independientes.
- Configurar el webhook HTTPS de produccion (/webhook), secreto exclusivo y eventos de Checkout completado/asincro, expirado, facturas y cambios/cancelaciones de suscripcion. Probar entregas reales y monitorizar errores.
- Configurar Customer Portal de Stripe (facturas, medio de pago, cancelacion al fin del periodo); no permitir cambios arbitrarios de precio en Portal antes de soportar los cambios de plan y prorrateos.
- Probar subida, descarga y borrado contra el bucket de staging, politicas de acceso y backups de Mongo/S3. El bloqueo de rutas publicas no revoca URLs de archivos ya compartidas.
- Validar URL de API, HTTPS, CORS, OAuth de Google/Apple/Facebook, correo, WhatsApp y webhooks de produccion. La configuracion Angular de navegador espera /api; la configuracion nativa y Google Client ID deben revisarse antes de publicar.
- Actualizar runtime Node a una version LTS soportada, revisar dependencias y secretos. Medir carga, memoria y p95/p99 con datos representativos en staging; no extrapolar TPS de la maquina local.
- Repetir toda la suite, pruebas de cliente movil/tablet/escritorio y flujos de recuperacion, configurar monitoreo, alertas y plan de rollback.
- Pendientes de facturacion: reembolsos/disputas, cambios entre suscripciones con prorrateo y concurrencia de cupos Planner. No asumir que el alta y la cancelacion cubren todos los ciclos de facturacion.

## Reproducir

```powershell
npm run test:hardening
npm run smoke:mvp
npm run test:integration-guide
npm run test:stripe
$env:STRIPE_TEST_COMPLETE = 'true'
$env:STRIPE_TEST_PACKAGE = 'planner_studio_monthly'
npm run test:stripe
```

El script Stripe rechaza claves Live; sin STRIPE_TEST_COMPLETE solo comprueba una sesion impaga y la expira. Con la variable activada, completar Checkout con una tarjeta de prueba; la suscripcion creada por ese script se cancela al terminar.
