# Velisse: acceso y operacion de los entornos

Estado verificado el 23 de diciembre de 2026. La beta de produccion todavia tiene acceso limitado por IP. No es el lanzamiento publico.

| Entorno | Enlace | Estado |
| --- | --- | --- |
| Produccion beta | https://d3qkhrbm36g9qm.cloudfront.net | Backend 000ca06, frontend d379595, Google activo en prueba |
| Staging | https://d3rcpqu85e5dwp.cloudfront.net | Backend 24d1b3a, pruebas aisladas |
| Dominio publico | https://velisse.kyndrasoft.com | Sitio de presentacion y paginas legales |
| OpenWA staging | https://openwa-velisse.kyndrasoft.com/ | Panel protegido por IP, sesion QA |
| OpenWA produccion | https://openwa-prod-velisse.kyndrasoft.com/ | HTTPS operativo; acceso limitado por IP; clave creada |

## Vincular el numero de WhatsApp

Si el panel muestra `Forbidden` por HTTPS, primero verifica la IP publica del operador. El 23 de diciembre las cuatro entradas privadas respondieron 403 tras cambiar nuevamente la IP. No significa que el contenedor o la clave hayan fallado. No volver a generar la clave ni reiniciar OpenWA por ese motivo.

El panel usa una API key de operador, no una contrasena convencional. La clave se limita a la sesion correspondiente. No se debe usar la clave maestra ni guardarla en Git o en mensajes.

1. Una vez confirmada la disponibilidad de OpenWA produccion, abre Lightsail, instancia `velisse-prod`, Connect using SSH. Recupera personalmente la clave:

   ```bash
   sudo docker exec velisse-production-beta-openwa-1 cat /app/data/.dashboard-operator-key
   ```

2. Abre el panel de produccion. Pega la clave en el login. En Sessions, selecciona `velisse-production`, inicia la sesion y muestra su QR. Si no existe la clave/sesion, falta terminar el aprovisionamiento; no uses la de staging como sustituto.
3. En el telefono con el numero comercial: WhatsApp > Dispositivos vinculados > Vincular un dispositivo. Escanea el QR. Confirma que la sesion quede `ready`.
4. Aun no se enviaran invitaciones desde Velisse: el proveedor de la API sigue deshabilitado. Falta probar texto, imagen del pase, respuesta de error y persistencia tras reinicio; despues habilitarlo de forma controlada.

Para staging, la clave distinta se obtiene con:

```bash
sudo docker exec velisse-staging-openwa-1 cat /app/data/.dashboard-operator-key
```

Usar la sesion `velisse-staging-qa` y un numero de pruebas diferente. No habilitar ambas sesiones con el numero de produccion.

## Arquitectura y operacion

Consulta [arquitectura-velisse.svg](arquitectura-velisse.svg). Los dos entornos comparten una instancia Lightsail de 4 GB y 2 vCPU, pero tienen redes Docker, bases Atlas, almacenamiento S3, credenciales y respaldos independientes. No es una arquitectura de alta disponibilidad. Los respaldos de ambos entornos son diarios, cifrados y con retencion de 30 dias. Las ocho alarmas CloudWatch estaban OK en la ultima comprobacion; la confirmacion regional de Lightsail sigue pendiente.

## Pendientes de lanzamiento

- Google: cliente separado creado y habilitado en beta; selector de cuenta y rechazo de token invalido verificados. Falta completar inicio de sesion real y publicar OAuth. Facebook y Apple quedan fuera del lanzamiento.
- WhatsApp: HTTPS ya responde; restaurar acceso desde IP autorizada, vincular numero, probar envio y control de errores.
- Stripe Live: finalizar activacion legal y fiscal del titular; validar catalogo, webhook, compra y reembolso.
- SES: aprobado. Mantener consentimiento, bajas, rebotes y quejas, presupuestos de envio; solicitar autorizacion antes de ampliar el piloto real.
- QA: retirar fixtures sinteticos comprobados, cerrar pruebas concurrentes finales y verificar recuperacion de multimedia/configuracion.
- Dominio definitivo: conservar sitio legal, preparar SPA/API/media y enlaces canonicos, validar restricciones y tener rollback. Abrir publico solo despues de aprobar el lanzamiento.
