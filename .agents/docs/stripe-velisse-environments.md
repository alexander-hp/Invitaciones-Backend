# Stripe Velisse: configuracion verificada

Consulta de solo lectura realizada el 20 de diciembre de 2026:

| Entorno | Productos activos | Precios activos | Webhooks |
| --- | ---: | ---: | ---: |
| Velisse Test | 19 | 21 | 0 |
| Velisse Live | 0 | 0 | 0 |
| All Fitness Test (llave local anterior) | 8 | 8 | 0 |

Los 21 precios de Velisse Test tienen coincidencia unica por producto, moneda MXN,
importe y periodicidad con el catalogo del backend. No se crearon productos,
precios, clientes ni cobros en esta revision. La cuenta Live debe recibir su
propio catalogo y precios; los IDs de Test no son reutilizables en Live.

## Conectar el entorno de prueba correcto

Etapa 4: los 21 IDs de precios y el ID de cuenta Test ya quedaron asociados
en el .env local. La clave anterior de All Fitness no se reutiliza para
compras: la API rechaza la cuenta incorrecta. La autorizacion CLI de Velisse
no se completo, por lo que la clave y el secreto webhook de Velisse siguen
pendientes. En PowerShell, desde el backend:

```powershell
npm run connect:stripe:test
```

El comando pide los dos secretos sin mostrarlos, verifica cuenta, precios,
moneda y periodicidad consultando Stripe y actualiza solo las variables
STRIPE correspondientes. Reiniciar el backend tras completar. El script
test:stripe comprueba ademas que Checkout utiliza el price ID registrado.
No pegar claves en el chat ni en Git.

En el gestor de secretos del entorno local/staging, configurar la llave de
Velisse Test (no la de All Fitness). No enviar la llave por chat ni agregarla
al repositorio. Obtener el secreto del webhook de ese mismo entorno.

Variables no secretas ya verificadas:

```dotenv
STRIPE_MODE=test
STRIPE_EXPECTED_ACCOUNT_ID=acct_1UkAE9Fw5otRkxgP
STRIPE_PRICE_ESSENTIAL_6M=price_1UkAQLFw5otRkxgPTUSyX7zt
STRIPE_PRICE_SIGNATURE_12M=price_1UkAQYFw5otRkxgPZ1BRRmBq
STRIPE_PRICE_EXPERIENCE_12M=price_1UkAQaFw5otRkxgPCdtbhmPk
STRIPE_PRICE_EXTERNAL_DASHBOARD_12M=price_1UkASUFw5otRkxgPQyfJ6K7s
STRIPE_PRICE_PLANNER_STUDIO_MONTHLY=price_1UkASdFw5otRkxgPUvJEcsBD
STRIPE_PRICE_PLANNER_STUDIO_YEARLY=price_1UkAUMFw5otRkxgP6UHyp73B
STRIPE_PRICE_PLANNER_PRO_MONTHLY=price_1UkAUHFw5otRkxgPEknEletG
STRIPE_PRICE_PLANNER_PRO_YEARLY=price_1UkAUPFw5otRkxgPITXwfBTG
STRIPE_PRICE_ADDON_WHITE_LABEL=price_1UkAQcFw5otRkxgPU3qijMYE
STRIPE_PRICE_ADDON_EXTRA_GUESTS=price_1UkAQdFw5otRkxgP8cHdUq2F
STRIPE_PRICE_ADDON_EXTRA_PHOTOS=price_1UkAQfFw5otRkxgPJxCTJESj
STRIPE_PRICE_ADDON_DJ=price_1UkAQhFw5otRkxgPGMdMd8ih
STRIPE_PRICE_ADDON_PREMIUM_TEMPLATE=price_1UkAQjFw5otRkxgPbYX8EQDR
STRIPE_PRICE_ADDON_EXTRA_COLLABORATORS=price_1UkAQkFw5otRkxgPQGoMVMUm
STRIPE_PRICE_ADDON_EXTENSION=price_1UkAQmFw5otRkxgPaFZVQM15
STRIPE_PRICE_PRODUCT_ALBUM_BASIC=price_1UkAQxFw5otRkxgPej3VcvaW
STRIPE_PRICE_PRODUCT_ALBUM_LARGE=price_1UkAQzFw5otRkxgPmfpBSjdM
STRIPE_PRICE_PRODUCT_RENEWAL=price_1UkASaFw5otRkxgPcyKFucZZ
STRIPE_PRICE_SERVICE_ASSISTANCE=price_1UkASXFw5otRkxgPGZkTPrKM
STRIPE_PRICE_SERVICE_CUSTOM_DESIGN=price_1UkASYFw5otRkxgPvoqxpygn
STRIPE_PRICE_SERVICE_CONCIERGE=price_1UkAScFw5otRkxgPaJR9QzEj
STRIPE_PRICE_EVENT_12M=price_1UkAQYFw5otRkxgPZ1BRRmBq
```

Configurar STRIPE_EXPECTED_WEBHOOK_URL con la URL HTTPS publica exacta de
/webhook. Para desarrollo local puede utilizarse Stripe CLI para reenviar
eventos; la auditoria de endpoint remoto seguira sin aprobar mientras no exista
un endpoint registrado. Ejecutar:

```powershell
npm run audit:stripe
npm run test:stripe
```

La auditoria es de solo lectura. Falla si la cuenta o modo son incorrectos,
si falta algun precio, si no coincide con el catalogo, o si no existe un
webhook registrado para los eventos que gestiona la API. No imprime llaves.
Para realizar el cobro de prueba completo, seguir el checklist de etapa 2.

## Live

Cuenta de Velisse: acct_1UkADlCJDODNbVrU. Crear o copiar el catalogo, confirmar
impuestos y precios publicitados, conectar el webhook, activar Customer Portal
y configurar las credenciales de produccion en el gestor de secretos.
Usar STRIPE_MODE=live y los IDs propios de Live. Verificar requisitos de la
cuenta y ejecutar audit:stripe antes de habilitar cobros.
El checkout con NODE_ENV=production rechaza precios sin configurar y exige
cuenta/modo explicitos y secreto de webhook.
