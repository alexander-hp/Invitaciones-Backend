# Etapa 6: facturacion, seguridad y preflight

## Validado el 20-21 de diciembre de 2026

- Stripe CLI autorizado exclusivamente para Velisse Test para las pruebas.
  Cuenta Test acct_1UkAE9Fw5otRkxgP, 19 productos y 21 precios activos
  coinciden por ID, importe MXN y periodicidad. Checkout Signature por
  MXN 249 y Planner Studio por MXN 399/mes completados con tarjeta ficticia.
  Las sesiones impagas no activan beneficios. Webhooks reales reenviados
  por CLI respondieron HTTP 200.
- Portal Test configurado con historial de facturas, cambio de tarjeta,
  cancelacion al fin del periodo y cambios de plan desactivados. La API
  creo una sesion real y verifico cancelacion programada con acceso activo,
  seguida de cancelacion inmediata de la suscripcion de prueba.
- El bloqueo Mongo por cuenta y la clave de idempotencia de Stripe evitan
  crear dos sesiones de suscripcion en solicitudes concurrentes. La prueba
  simula perder la respuesta de Stripe y reintentar cuatro veces en paralelo.
  Si queda una compra sin session ID mas de 23 horas, investigar en Stripe
  con paymentId antes de marcarla fallida; no crear otro cobro a ciegas.
- Webhooks de WhatsApp requieren autenticacion en produccion. OpenWA envia
  X-Webhook-Token, Meta firma con su app secret. Se rechazan callbacks
  Stripe de otro modo. Los logs HTTP no registran URLs con tokens; los
  errores 5xx incluyen requestId en lugar de informacion interna. El proxy
  a MinIO local queda deshabilitado en produccion.
- Inspeccion de URLs y exportacion de imagenes: solo destinos HTTP(S)
  publicos, IP verificada y fijada en la conexion, redirecciones verificadas,
  timeout y limite de descarga. Se probo una imagen publica real y se
  rechazaron direcciones internas y respuestas demasiado grandes.
  Aplicar tambien restricciones de salida de red en staging y produccion.
- audit:release verifica configuracion sin imprimir secretos. audit:stripe
  verifica catalogo, portal y webhook remoto; charges_enabled es un requisito
  de Live, no de un sandbox. La auditoria local de release falla correctamente:
  no es un entorno de staging publico.

## Pruebas

- Backend: check, test:stripe-config, test:release-config, test:rsvp-migration,
  test:hardening, test:visual-persistence, test:public-media, test:whatsapp, test:whatsapp-pass,
  test:integration-guide y smoke:mvp correctas.
- audit:rsvp: cero duplicados y ambos indices unicos requeridos.
- npm audit --omit=dev backend: cero avisos.
- Frontend Angular 13: 175 pruebas correctas, compilacion de produccion
  correcta. 7.58 MB iniciales, 1.05 MB de transferencia estimada; advertencia
  de CSS del editor y CommonJS. La migracion del framework sigue aplazada.
- Docker: imagen velisse-api:hardening-stage6, Node 22.24.0, /ready 200,
  proxy de medios local 404 bajo NODE_ENV=production, SIGTERM exit 0.

## Carga mixta local

LOAD_SECONDS=120, LOAD_CONCURRENCY=20,50, LOAD_WRITES=true.
20 eventos, 3000 invitados, 100 capas por invitacion, Mongo temporal,
proveedores simulados y limitadores de produccion deshabilitados.

| Concurrentes | Solicitudes | RPS | p95 ms | p99 ms | Errores | RSS MB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 20 | 17532 | 146 | 304.3 | 348.2 | 0 | 329 |
| 50 | 15180 | 126 | 800 | 849.7 | 0 | 340 |

Total: 32712 solicitudes, 6546 escrituras RSVP, 200 respuestas distintas
y cero duplicados. P99 RSVP a 50 concurrentes: 889.4 ms.
Prueba en Node 20 local, no representa una garantia de capacidad, TPS
remotas ni disponibilidad en produccion.

## Bloqueos de salida a produccion

1. Velisse Live sigue sin habilitar cobros ni transferencias, detalles de
   cuenta incompletos, 0 productos, 0 precios y 0 webhooks. Completar la
   verificacion comercial/identidad en Stripe, aprobar catalogo definitivo
   y configurar sus propios secretos, precios, portal y webhook HTTPS.
   No reutilizar IDs Test. No se ha modificado la cuenta Live.
2. Provisionar staging remoto con HTTPS, base separada y bucket aislado.
   S3 HeadBucket OK; las credenciales locales no permiten consultar CORS
   ni bloqueo de acceso publico. No se modificaron datos de usuarios.
   Verificar PUT firmado, GET desde la CDN y DELETE en bucket de staging.
   SMTP verify OK sin enviar correos; probar entrega y DNS del remitente.
3. OpenWA configurado pero no disponible. Configurar token de callback en
   el emisor/reverse proxy, conectar sesion y probar imagen y texto; validar
   la alternativa oficial Meta si se habilita. Google/Apple/Facebook OAuth
   no estan configurados localmente; verificar los proveedores publicados.
4. Definir politicas de devolucion/disputa y prorrateo antes de automatizar
   revocaciones. No eliminar invitados, fotos o eventos por un reembolso.
   Falta reconciliacion de IDs de cliente de cuentas Stripe antiguas.
5. Ejecutar carga sostenida 30-60 min en staging, incluyendo guardado,
   publicacion, RSVP y medios, pruebas de fallo de Mongo y restauracion.
   Configurar alertas del proveedor, almacenamiento seguro de logs y
   rollback. El limite de peticiones sigue siendo por proceso; no usarlo
   como limite global de replicas.
6. Revisar vulnerabilidades del frontend con el responsable de seguridad.
   No declarar listo para produccion solo porque pasan los tests; Angular
   13 queda explicitamente fuera de la actualizacion de esta etapa.
