# Etapa 7: simulacro de recuperacion y preparacion de infraestructura

## Resultado local

Se construyo la imagen del backend de la rama `codex/production-hardening`
con Node 22, sin copiar `.env`. El simulacro usa dos contenedores MongoDB 7
temporales, nombres aleatorios y una red Docker dedicada. No utiliza la base
local existente, credenciales de AWS ni proveedores de correo/pago.

Ejecutar desde el backend en Windows con Docker y Node disponibles:

```powershell
powershell -NoProfile -File scripts/testRecovery.ps1
```

La prueba construye la imagen, ejecuta el flujo MVP, detiene la API de origen,
crea un archivo comprimido con `mongodump`, restaura en otra base mediante
`mongorestore` y compara colecciones, conteos, nombres de indices y datos de
invitacion/invitado/RSVP. Luego prueba login y acceso privado desde la API
restaurada. Finalmente detiene solamente el Mongo temporal de destino y
comprueba `/ready` 503, `/health` 200 y `/ready` 200 al volver a arrancar.
El script elimina sus contenedores, volumes, red y archivo temporal al terminar.

Resultados del simulacro del 21 de diciembre de 2026:

- Smoke MVP completo: PASS, incluyendo actualizacion de RSVP sin duplicados.
- 10 documentos restaurados, 0 errores. Inventario e indices coincidentes.
- Login y acceso privado a invitacion restaurada: PASS.
- Archivo comprimido 4699 bytes; respaldo y restauracion 4.49 s.
- Perdida y recuperacion de MongoDB: PASS.

No representa un RTO/RPO medido con datos reales ni reemplaza los backups
automatizados del proveedor. Probar un snapshot de staging con volumen
representativo antes del lanzamiento; no restaurar encima de produccion.

## Infraestructura acordada

- Backend en EC2; MongoDB en infraestructura existente, con base nueva
  `velisse_prod` y usuario de aplicacion limitado a esa base. Staging debe
  usar `velisse_staging` y otro usuario, sin acceso a produccion.
- No reutilizar la base ni usuarios de All Fitness. Restringir el acceso de
  red a la IP de salida fija del backend y exigir TLS. Nunca abrir MongoDB
  a `0.0.0.0/0` ni subir URI/secretos a Git.
- Frontend en S3 privado con CloudFront y HTTPS; mantener las rutas legales
  ya publicadas. Desplegar staging por separado del frontend definitivo.
- EC2: IAM minimo, IMDSv2 obligatorio, disco gp3 cifrado, solo HTTPS publico
  (HTTP para ACME/redireccion si corresponde), API interna sin puerto 4000
  abierto, administracion por SSM o SSH restringido. Configurar presupuesto,
  alertas, logs y persistencia de secretos antes de habilitar trafico.
- La instancia EC2 y el despliegue aun no se han creado.
  Meta sigue devolviendo 403 al intentar extraer
  la pagina de eliminacion de datos; las rutas legales si son accesibles.

## Atlas: provisionamiento confirmado

Se crearon dos proyectos distintos en la organizacion Ale, cada uno con
su propio cluster Free (M0) en AWS us-east-1, MongoDB 8.0.40:

| Proyecto | Cluster | Base | Estado |
| --- | --- | --- | --- |
| Velisse-Prod | velisse-prod | velisse_prod | Activo |
| Velisse-Staging | velisse-staging | velisse_staging | Activo |

Las dos bases se verificaron en Data Explorer con una coleccion vacia
`systemsettings`, sin datos de muestra. Ambos planes cuestan USD 0/hora,
tienen 512 MB de almacenamiento y maximo 500 conexiones. Backups y
autoescalado deshabilitados. No se modificaron otros proyectos.

Falta crear usuarios de aplicacion con `readWrite` limitado a la base
correspondiente y autorizar la IP de EC2 (no se ha abierto acceso global).
Recomendacion EC2: t3a.medium Linux x86_64, 2 vCPU, 4 GiB RAM, 30 GiB gp3
cifrado e IPv4 fija. Estimacion USD 33.50/mes base a 730 h, sin trafico,
creditos extra, snapshots, impuestos ni otros servicios. Sin contratar.

## Siguiente verificacion

Configurar credenciales independientes, HTTPS, S3/CORS con PUT/GET/DELETE
real, correo transaccional, y OpenWA en staging; ejecutar 30-60 min de
carga, validar alertas y rollback. Stripe Live se mantiene deshabilitado
hasta completar la verificacion comercial y la configuracion del catalogo.
