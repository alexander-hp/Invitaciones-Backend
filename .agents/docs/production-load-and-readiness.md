# Etapa 3: capacidad local y preflight

## Benchmark

Comando: npm run test:load

Mongo local, API Node 20.11.1 en el mismo equipo, 20 eventos, 3,000 invitados,
100 capas de texto por invitacion. Mezcla de 60% invitacion publica, 20% lista
de invitados y 20% metricas. Tres intervalos de 8 segundos, concurrencia
cerrada, sin llamadas externas, sin limitador de produccion. La base temporal
load_test_* se elimina al finalizar. Las latencias incluyen HTTP local y
lectura de la respuesta, no renderizado de navegador ni carga de imagenes.

| Concurrencia | RPS | p95 ms | p99 ms | Errores | RSS MB |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 156 | 54 | 67 | 0 | 274 |
| 20 | 137 | 216 | 237 | 0 | 293 |
| 50 | 147 | 494 | 567 | 0 | 322 |

3,577 solicitudes, todas correctas. A 50 concurrentes, la ruta publica bajo
de p99 506 ms a 401 ms al evitar consultar dos veces evento, propietario e
invitacion. Las ejecuciones comparten recursos con otros procesos locales,
por lo que no constituyen una garantia estadistica de mejora general.

No extrapolar usuarios simultaneos ni TPS de escritura desde estas cifras.
Repetir en staging con red real, navegadores, cache, S3, replicas,
limitadores reales y al menos una prueba sostenida de 30-60 minutos.
Medir por separado RSVP, subida de fotos, guardado y publicacion.
Los parametros LOAD_SECONDS, LOAD_EVENTS, LOAD_GUESTS y LOAD_CONCURRENCY
permiten variar la carga acotadamente.

## Correctivos

- Indices RSVP: MongoDB rechazaba el filtro parcial con exists:false.
  Ahora los indices unicos incluyen event, invitation e identidad, con
  filtros parciales por tipo de identidad. La invitacion ausente o nula
  representa el portal externo. Verificacion en base temporal desde cero.
- Antes de migrar bases existentes: respaldar, revisar duplicados, crear
  los nuevos indices y comprobarlos. Los antiguos indices invitation_1_guest_1
  e invitation_1_emailNormalized_1, si existen, deben retirarse de forma
  controlada despues de verificar los nuevos. No ejecutar syncIndexes ni
  eliminar registros automaticamente. Ejecutar npm run audit:rsvp (solo
  lectura, sin datos identificables). En la base local actual se detectaron
  dos grupos de respuestas duplicadas por invitado y cero por email; por
  ello el indice unico por invitado no se pudo crear. Revisar primero
  respuestas, historial y acompaniantes; conservar una respuesta canonica
  segun la decision del responsable del evento.
- /health para proceso, /ready para conexion Mongo. No exponer informacion
  de configuracion. El webhook Stripe no consume la cuota de peticiones de
  un invitado. Configurar TRUST_PROXY solo con redes/IP del proxy real;
  probar las cuotas desde IPs distintas en staging. El limitador actual
  tiene memoria por proceso: para replicas usar contador compartido.
- Limite de intentos de autenticacion y respuesta 401 ante JWT invalido.
- Stripe: auditar cuenta, modo, precios y webhook, ver stripe-velisse-environments.md.

## Proveedores locales (sin envio ni escritura)

- S3 HeadBucket: OK con credenciales actuales. Falta PUT/GET/DELETE en bucket
  aislado de staging y validar URLs firmadas, CORS y politicas de acceso.
- SMTP verify: OK, no se envio correo. Falta entrega real y SPF/DKIM/DMARC.
- OpenWA: configurado pero unreachable. Pruebas simuladas de proveedores y
  pase de imagen correctas. Falta servicio accesible y sesion conectada.
- Google, Apple y Facebook: sin credenciales configuradas en backend local.
- Stripe: Test correcto en cuenta Velisse, Live vacio, webhook sin registrar.
  El .env local aun utiliza la llave de prueba de All Fitness. Cambiar
  credenciales por las de Velisse de forma segura antes del siguiente checkout.

## Pendientes previos a produccion

1. Staging con sus propios secretos, equipos/roles de prueba y backups.
2. Activacion Stripe Live, webhooks reales, reembolsos/disputas, prorrateo y
   concurrencia de cupos Planner.
3. Migracion de indices y revisar expiracion de eventos existentes.
4. Carga sostenida, prueba de escrituras y prueba de perdida de Mongo.
5. Alertas de errores 5xx, latencia por ruta, memoria, DB, cola/envios y
   capacidad de rollback. Actualizar Node LTS y revisar dependencias.
