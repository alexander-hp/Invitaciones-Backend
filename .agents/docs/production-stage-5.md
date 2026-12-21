# Etapa 5: dependencias y validacion de release

## Backend

- Mongoose 9.13.6, Express 4.22.3 y Zod 4.6.7.
- npm audit --omit=dev: cero avisos. Quedan tres avisos de herramientas
  de desarrollo segun la consulta npm de esta fecha; no forman parte
  de la imagen con npm ci --omit=dev.
- Se mantienen hooks de generacion de codigos de invitado, permisos y
  actualizaciones atomicas de pagos mediante updatePipeline explicito.
- Se mantiene el contrato de error 400 con details.fieldErrors e
  issues.path, incluso en documentos visuales anidados.
- Node >=22.12 para el backend. La imagen con Node 22.24.0 compila, responde
  en /ready, genera PNG de pase y procesa SIGTERM. Mongo 7 sigue operativo.
- Pruebas de hardening, migracion RSVP, configuracion Stripe, WhatsApp
  simulado, pases, integraciones, publicacion y smoke MVP correctas.
- Nueva prueba test:visual-persistence: borrador separado de publicacion,
  estilos responsive, validacion de altura / radio, permisos de vista
  previa, historial y configuracion de plantillas.
- CI actualizado con Mongo temporal y Node 22, auditoria y regresiones
  antes de merge. Los workflows de GitHub no se ejecutaron remotamente.

## Stripe

Los 21 precios Test siguen asociados. audit:stripe sigue rechazando la
clave de All Fitness; perfil CLI Velisse sin autorizar. No se efectuaron
cobros ni cambios remotos. Completar npm run connect:stripe:test y
probar checkout con el ID de precio real y webhook de Velisse.

## Frontend y pendientes

Angular 13 permanece fuera de soporte; la auditoria de dependencias
de produccion del proyecto mostro 27 avisos antes y 23 despues de
actualizar jsPDF y aplicar correcciones compatibles. No son todos
necesariamente parte del bundle de navegador (por ejemplo CLI).
No equivale a que el frontend este listo para produccion. Se necesita
una migracion por versiones mayores de Angular, revisar Capacitor
y las dependencias Excel, y repetir pruebas de editor, plantillas,
formularios y renderer por dispositivo.

Ver la guia de configuracion de despliegue en el repositorio frontend.
Faltan staging remoto, Stripe Live, OAuth real, pruebas de S3 en bucket
aislado, OpenWA, monitoreo, carga prolongada y rollback.
