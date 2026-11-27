# Ajustes administrativos de puntos

## Configuración y ownership

Se reutilizan Users, Gateway, Redis y Billing. Premium, compras y compensaciones
conservan `discordia_billing` con el mismo rol restringido. No hay nuevos servicios,
bases, migraciones ni importación de datos de Billing independiente.

Completar manualmente el `.env`, sin imprimirlo ni subirlo a Git:

```dotenv
BILLING_STAFF_POINTS_ENABLED=true
BILLING_STAFF_POINTS_MAX_ABSOLUTE_DELTA=50000
BILLING_STAFF_POINTS_USERS_TIMEOUT_MS=3000
STAFF_POINT_ADJUSTMENT_RATE_LIMIT_MAX_ATTEMPTS=5
STAFF_POINT_ADJUSTMENT_RATE_LIMIT_WINDOW_SECONDS=60
INTERNAL_SERVICE_TOKEN=
```

El secreto interno es opcional. Ausente/vacío, Billing omite el header y Users
mantiene JWT staff + revocación fail-closed; se confía además en la red privada.
No habilitar la variable global únicamente para ajustes: afecta otros flujos
(Messaging/música requieren completar su envío). Si se decide configurarla,
generarla con `openssl rand -hex 32`; no reutilizar credenciales de MP.
JWT_SECRET debe estar definido, no vacío y ser idéntico en Users, Gateway y Billing.
No se impone un mínimo de longitud para compatibilidad con sesiones existentes;
se recomienda una clave aleatoria fuerte. Una rotación requiere coordinación:
no se cambia automáticamente ni se conservan necesariamente las sesiones anteriores.
INTERNAL_SERVICE_TOKEN ya lo usan otros servicios; al
introducirlo o rotarlo, recrear todos sus consumidores (por ejemplo Presence), no
solo Users. No hacer una rotación parcial en un stack activo.

Los ejemplos habilitan explícitamente staff. El fallback de ambos Compose es
`false` cuando un `.env` anterior aún no declara el flag: se preserva Premium sin
activar administración con configuración incompleta. Agregar variables al `.env`
no actualiza contenedores existentes: deben recrearse.

| Infra | Runtime Billing |
| --- | --- |
| BILLING_STAFF_POINTS_ENABLED | BILLING_STAFF_POINTS_ENABLED |
| BILLING_STAFF_POINTS_MAX_ABSOLUTE_DELTA | STAFF_POINTS_MAX_ABSOLUTE_DELTA |
| BILLING_STAFF_POINTS_USERS_TIMEOUT_MS | STAFF_POINTS_USERS_TIMEOUT_MS |
| JWT_SECRET | JWT_SECRET |
| INTERNAL_SERVICE_TOKEN | INTERNAL_SERVICE_TOKEN |
| Origen privado fijo | USERS_SERVICE_URL=http://users:8000 |

Las variables STAFF_POINT_ADJUSTMENT_RATE_LIMIT_* se pasan sin renombrar a Gateway.
Todas las réplicas deben compartir límites y el mismo Redis/base lógica. El
preflight valida el flag, secretos y rangos, sin mostrar sus valores. También
rechaza código antiguo sin controller Billing, ruta Users registrada o seguridad
staff de Gateway. Las ramas de `deploy/branches.conf` deben contener los cambios
de los tres servicios antes del despliegue; no se modifican ramas automáticamente.

## Seguridad y contratos

- Billing consulta `GET http://users:8000/internal/billing/users/:userId` con el
  Bearer del actor y `x-internal-token` privado cuando esté configurado. Mantiene su verificación independiente
  del JWT y las transacciones/idempotencia de wallet; Infra no calcula saldos.
- Users y Gateway usan `redis://redis:6379`, base lógica 0. Users escribe las marcas
  `password_revoked:<uuid>` que ambos verifican. No se agrega otro Redis.
- Las solicitudes públicas staff pasan por Gateway. Todas requieren staff y sesión
  válida; Redis caído o revocación fallida producen rechazo fail-closed. El POST
  tiene cuota distribuida independiente; 429 incluye Retry-After. Conservar la misma
  clave idempotente al reintentar. GET no consume cuota de ajustes.
- Modelo acordado con Users: rol global staff del JWT más revocación, no reconsulta
  del rol actual del actor en PostgreSQL. Cambiar rol o estado exige revocar sesiones
  para cortar inmediatamente el acceso. La existencia/estado del destinatario sí se
  consulta en Users y admite suspendidos y otros staff.
- Caddy bloquea `/internal/*` con 404 antes del proxy genérico; nunca enruta a
  `users:8000` ni `billing:4060` directamente. Solo los dos webhooks MP exactos
  conservan el bypass a `billing:4061`, sin cambiar HMAC ni credenciales.
- Producción no publica Users ni los listeners Billing. Local fija el puerto de
  debug Users 8000 en **127.0.0.1**, incluso con LOCAL_BIND_ADDRESS=0.0.0.0. Otros
  equipos/Mobile deben usar Gateway. Billing conserva su callback local en loopback.
- Ningún secreto se pasa al frontend/Backoffice ni a los jobs de migración. Usar
  `docker compose config --quiet`: el config completo contiene secretos. Los
  `env_file: .env` heredados de backends siguen existiendo; esto no introduce un
  gestor de secretos ni aislamiento frente a un contenedor confiable comprometido.
- POINTS_CLI_ALLOW_WRITES sigue ausente del entorno Billing y se elimina al arrancar.
  El preflight productivo rechaza habilitarlo. No se habilita un CLI administrativo.

La documentación anterior de Billing que exigía consultar el rol actual del actor
debe alinearse con la decisión posterior JWT + revocación. El cliente HTTP sí es
compatible con Users. No se modifica código ni documentación de otros repositorios.

## Arranque, salud y rollback

Se conserva `postgres saludable -> billing-db -> billing-migrate + seed -> billing`.
Gateway ya espera Users y Redis saludables. No se agrega dependencia dura de Users a
Billing: si cae, se bloquea administración, no el proceso de Premium. El wrapper
rechaza staff sin JWT suficiente, con un secreto interno configurado inválido o con un origen distinto al privado;
Billing valida sus límites. Deshabilitar staff no activa funcionalidades dormidas.

`/livez` y `/readyz` conservan su semántica. Readiness de Billing verifica DB, no
toda la cadena administrativa: un 200 no demuestra que Users esté accesible. Usar
un GET staff autenticado para verificar integración, nunca una compensación real.

Para deshabilitar ajustes: BILLING_STAFF_POINTS_ENABLED=false y recrear Billing.
Gateway puede conservar sus controles. No borrar wallets ni movimientos, ni revertir
migraciones o restaurar bases para cambiar esta configuración.

## Validación local manual, sin ajustar puntos

1. Revisar código compatible Billing/Users/Gateway y completar las variables.
2. `docker compose config --quiet`.
3. `docker compose up -d --build`, con el procedimiento local existente. Si se cambia
   el secreto global, recrear todos sus consumidores. No usar `down -v`.
4. Revisar `docker compose ps` y los healthchecks existentes.
5. Con JWT de acceso staff del login normal y UUID de un destinatario existente:

   ```http
   GET http://localhost:3000/billing/staff/users/<uuid>/wallet
   Authorization: Bearer <access token staff>
   ```

   Debe devolver saldo, también para suspendidos y otros staff. No enviar el token
   interno desde el navegador. No crea wallet. Usuario común: 403; sesión inválida:
   401. Consultar después `/wallet/movements?limit=50` por el mismo Gateway.

No se desplegó producción. Cuando se autorice, seguir [Billing productivo](billing-production.md),
primero `scripts/deploy.sh --check`, con los commits en las ramas de despliegue.

## Pruebas aisladas

```bash
node --test test/billing-startup.test.mjs test/billing-production.test.mjs test/staff-points-config.test.mjs
sh scripts/test-billing-compose.sh
STAFF_POINTS_TEST_INTERNAL_TOKEN= sh scripts/test-billing-compose.sh
sh scripts/test-billing-production.sh
bash -n scripts/deploy.sh
sh -n scripts/start-billing.sh scripts/test-billing-compose.sh
git diff --check
```

Los tests de configuración usan fixtures ficticios, no `.env` real. La prueba local
usa imágenes reales de Billing/Users/Gateway, **dos procesos Gateway**, PostgreSQL
temporal en tmpfs y Redis aislado en red sin Internet ni puertos publicados. Solo
inserta usuarios ficticios en esa DB; usa GET y POST inválidos para comprobar cuota
sin compensaciones. Verifica revocación entre procesos, caída de Redis y cero
escrituras en Wallet, LedgerEntry, PointPurchase e IdempotencyRecord.

La prueba productiva es otro proyecto aislado con Caddy HTTP y credenciales falsas:
no despliega, no solicita certificados públicos ni realiza pagos. Los proyectos se
eliminan al terminar y nunca usan volúmenes habituales de Billing o Infra.
