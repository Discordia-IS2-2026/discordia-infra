# Puntos en Infra: local y producción

## Contratos y ownership verificados

Billing posee Premium, PointPackage/PointPurchase/PointPayment/PointCheckout,
inbox PointOrderNotification, hechos PointCharge, Wallet y LedgerEntry. Todos usan
la misma base `discordia_billing`, con rol restringido `billing`, dentro del
PostgreSQL compartido. No se toca la instalación/volumen independiente de Billing.
No hay consultas desde otros servicios a sus tablas ni nuevo RabbitMQ para Puntos.

Los dos Compose usan el Dockerfile hermano: target `migrations` ejecuta
`prisma migrate deploy && node dist/seed.js`; target `runtime` copia `dist` compilado.
Orden: `postgres` healthy → `billing-db` exitoso → `billing-migrate` exitoso → Billing.
El arranque de Billing vuelve a asegurar el catálogo antes de HTTP/webhooks/workers.
Los cuatro paquetes habilitados son Básico (100 / ARS 1.000), Popular (550 / 5.000),
Grande (1.200 / 10.000), Máximo (2.600 / 20.000). UUID/códigos estables, solo inserta
faltantes, conserva ediciones; no modifica compras/snapshots/ledger. El ejemplo
histórico no se expone. No hay nuevas migraciones en Infra.

Gateway verifica JWT/revocación e inyecta identidad, ignora la identidad del navegador.
El proxy `/billing` admite los cinco contratos:

- GET `/billing/point-packages`
- POST `/billing/me/point-purchases` (Idempotency-Key obligatoria)
- GET `/billing/me/point-purchases/:purchaseId` (solo propia)
- GET `/billing/me/wallet`
- GET `/billing/me/wallet/movements` (cursor)

No se hicieron cambios en esos contratos. Creación de checkout, reconciliación y
acreditación siguen siendo responsabilidad de Billing; redirigir al checkout o
recibir 200 de un webhook no demuestra pago confirmado.

## Configuración

Agregar a `.env.local` o `.env` productivo, sin sobrescribir secretos existentes:

| Infra                                           | Variable dentro de Billing              | Uso                                                                             |
| ----------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------- |
| BILLING_POINTS_ENABLED                          | BILLING_POINTS_ENABLED                  | false por defecto; habilita configuración/worker financiero y webhook de Puntos |
| BILLING_POINTS_CHECKOUT_ENABLED                 | POINTS_CHECKOUT_ENABLED                 | false por defecto; true permite iniciar checkouts/worker de recuperación        |
| BILLING_POINTS_INTENT_TTL_MINUTES               | POINTS_INTENT_TTL_MINUTES               | 30 minutos por defecto; rango 1–120                                             |
| BILLING_MERCADOPAGO_POINTS_ACCESS_TOKEN         | MERCADOPAGO_POINTS_ACCESS_TOKEN         | Token de la aplicación independiente de Puntos                                  |
| BILLING_MERCADOPAGO_POINTS_BACK_URL             | MERCADOPAGO_POINTS_BACK_URL             | Retorno HTTPS; no acredita puntos                                               |
| BILLING_MERCADOPAGO_POINTS_COLLECTOR_ID         | MERCADOPAGO_POINTS_COLLECTOR_ID         | Cuenta vendedora esperada, ID numérico                                          |
| BILLING_MERCADOPAGO_POINTS_APPLICATION_ID       | MERCADOPAGO_POINTS_APPLICATION_ID       | Aplicación Puntos esperada, ID numérico                                         |
| BILLING_MERCADOPAGO_POINTS_NOTIFICATIONS_SECRET | MERCADOPAGO_POINTS_NOTIFICATIONS_SECRET | Firma propia, mínimo 32 caracteres                                              |
| BILLING_MERCADOPAGO_POINTS_LIVE_MODE            | MERCADOPAGO_POINTS_LIVE_MODE            | false sandbox, true real; debe coincidir con la cuenta usada                    |
| BILLING_MERCADOPAGO_POINTS_TIMEOUT_MS           | MERCADOPAGO_POINTS_TIMEOUT_MS           | 10000 ms por defecto; 1–30000                                                   |

Nunca reutilizar token/HMAC Premium. Las variables Premium existentes no cambian.
Para habilitar nuevas compras, ambos flags deben ser true y el grupo MP completo.
El ejemplo productivo deja ambos flags en false para permitir preparar Premium
antes de configurar Puntos. El preflight de artefactos solo exige los componentes
específicos de Puntos cuando `BILLING_POINTS_ENABLED=true`; no omite esa comprobación
al pausar únicamente nuevos checkouts.
Para pausar solo nuevos checkouts, dejar `BILLING_POINTS_ENABLED=true` y checkout
false: la verificación/webhooks de compras existentes siguen funcionando.
**No apagar BILLING_POINTS_ENABLED con compras pendientes** sin un plan de recuperación.

`scripts/start-billing.sh` es un gate de configuración de Infra: si Puntos está
deshabilitado elimina las variables dormidas de Puntos del proceso hijo, incluso
valores parciales inválidos; no afectan Premium. Cuando se habilita exige el grupo
completo y Billing valida sus tipos, independencia e identidad. No relaja HMAC ni
validaciones financieras. El script no ejecuta migraciones/pagos ni tiene lógica de saldo.
El seed/catálogo y lecturas de wallet siguen disponibles aunque MP esté deshabilitado.
No configurar `POINTS_TEST_*` ni `POINTS_CLI_ALLOW_WRITES`: no se inyectan en Billing;
el wrapper además elimina CLI_ALLOW_WRITES y el preflight productivo rechaza true.

Gateway recibe `POINT_PURCHASE_RATE_LIMIT_MAX_ATTEMPTS=5` y
`POINT_PURCHASE_RATE_LIMIT_WINDOW_SECONDS=60`, configurables, con Redis existente
`redis://redis:6379`. Solo POST point-purchases: cuota por UUID autenticado,
compartida entre instancias, 429 con Retry-After. También cuentan reintentos:
esperar Retry-After y repetir **la misma** clave. GET/consultas y Premium no consumen
esa cuota. Si Redis falla, ese POST responde 503; no se concede acceso por defecto.

## Routing y Mercado Pago Developers (manual)

Producción: registrar en la aplicación de **Puntos**, sin cambiar la de Premium:

```text
https://<API_DOMAIN>/billing/webhooks/mercadopago/points
```

Seleccionar las notificaciones de órdenes de Checkout Pro Orders API y guardar el
secret correspondiente en `BILLING_MERCADOPAGO_POINTS_NOTIFICATIONS_SECRET`.
Referencia oficial: https://www.mercadopago.com.ar/developers/es/docs/checkout-pro-orders/notifications
El receptor actual espera `type=order`, `data.id`, X-Signature y X-Request-Id;
confirmar ese formato con el delivery del panel antes de habilitar tráfico. No
confundir Orders API con IPN/Preferences ni adaptar el parser desde Infra.
Elegir entorno/cuenta/APP_ID coherentes; false no convierte un token real en sandbox.

Premium conserva `https://<API_DOMAIN>/billing/webhooks/mercadopago`.
Caddy enruta ambas rutas exactas a 4061 sin quitar prefijos, query, body o headers.
El resto pasa por Gateway/JWT; rutas vecinas/trailing slash no tienen bypass.
4060, 4061 y PostgreSQL no se publican en producción. Solo Caddy 80/443.
En local solo 4061 está publicado en loopback; `ngrok http 4061` (o el
BILLING_WEBHOOK_PORT elegido) sirve únicamente para desarrollo, nunca producción.
No se crearon aplicaciones, URLs, secretos ni recursos externos desde esta entrega.

## Arranque, observabilidad y despliegue

Local:

```bash
docker compose --env-file .env.local config --quiet
docker compose --env-file .env.local up -d --build billing gateway
docker compose --env-file .env.local ps -a billing-db billing-migrate billing gateway
docker compose --env-file .env.local logs --tail=80 billing-migrate billing gateway
```

GET `/billing/point-packages` con JWT por localhost:3000 debe mostrar cuatro ofertas
(salvo ediciones/deshabilitaciones previas). Sin JWT: 401. Consultar wallet y
movimientos no crea wallets. No usar checkout como prueba de salud.

Producción (solo cuando se autorice desplegar):

1. Integrar los commits de Billing (catálogo automático + Puntos) y Gateway
   (rate limiter distribuido) en las ramas declaradas de `deploy/branches.conf`.
   Se conserva el manifiesto existente (`dev`); no cambiarlo silenciosamente a
   una feature branch. El preflight inspecciona los artefactos necesarios.
2. Backup protegido, conservar SHAs/imágenes previos, completar `.env` por el
   mecanismo seguro existente. No imprimir `compose config` completo ni entornos.
3. `scripts/deploy.sh --check`; luego, en ventana autorizada,
   `scripts/deploy.sh --timeout 900`. Build desde los repos seleccionados, jobs
   antes del runtime, healthchecks y validate/reload de Caddy existentes.
4. Verificar `/livez` (sin dependencias), `/readyz` (schema/DB, sin MP), catálogo
   autenticado, webhook GET=405 y POST sin firma=401 si habilitado. Si está apagado,
   Puntos devuelve 404 en el listener; Premium sigue funcionando.
5. Revisar logs por `operation`: `premium.*`, `points.checkout.*`,
   `points.payments.*`, `points.notification`; códigos sanitizados, leases/retries.
   Workers corren en el mismo proceso, no requieren servicios adicionales. Salud
   verde no verifica permisos MP ni un cobro. Docker no reinicia por unhealthy
   automáticamente: restart unless-stopped actúa cuando el proceso termina.

Las escrituras idempotentes del seed se verifican en pruebas temporales. No se
ejecutaron migraciones en bases existentes ni operaciones financieras reales.
Rollback: conservar schema y todos los datos; usar imagen anterior compatible y
restaurar configuración/Caddy acordados. No down -v, reset, migraciones inversas
ni restaurar backups viejos encima de pagos nuevos. Desactivar nuevos checkouts
no debe apagar la recepción/verificación de pagos pendientes.

## Pruebas

```bash
node --test test/billing-startup.test.mjs test/billing-production.test.mjs
sh scripts/test-billing-database.sh
sh scripts/test-billing-compose.sh
sh scripts/test-billing-production.sh
```

Proyectos únicos, PostgreSQL tmpfs, sin puertos ni red externa en pruebas de
Compose. La prueba productiva usa dos Gateways, Redis compartido, Caddy real,
tokens/HMAC ficticios, DTOs inválidos para probar límites sin crear compras,
webhooks sintéticos para inbox (sin acreditación), migraciones/seed repetidos y
preservación de otra DB. No prueba cobros reales, certificados/DNS productivos ni
credenciales MP. No hay pipeline CI propio en este repo: estos comandos quedan
listos para invocarse desde el CI existente, sin introducir otra plataforma.
