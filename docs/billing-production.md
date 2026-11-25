# Billing en producción

Para ajustes administrativos de puntos, ver [configuración y seguridad staff](billing-staff-points.md).
Incluye variables compartidas con Users, límites Gateway, preflight y validación sin movimientos reales.

Esta configuración prepara el despliegue; no provisiona AWS, no crea recursos de
Mercado Pago ni traslada datos de instalaciones independientes. Usar Docker local
para las pruebas y ejecutar los comandos de activación solo en una ventana acordada.

## Activación gradual de Puntos

El Compose productivo ya incluye Premium y Puntos en el mismo proceso y base de
Billing. No se necesita un nuevo servicio ni otra base. `.env.prod.example`
mantiene ambos flags de Puntos en `false` hasta completar sus credenciales; no
copiar el ejemplo sobre un `.env` existente ni deshabilitar verificadores con
compras pendientes.

Para activar Puntos, incorporar en las ramas de `deploy/branches.conf` tanto el
código de Billing como el rate limiter de compras de Gateway. El preflight permite
Premium con Puntos deshabilitado, pero rechaza habilitar Puntos si falta esa
integración: pasar variables a un Gateway antiguo no implementa el limitador.
Luego completar en el `.env` del servidor, sin versionarlo:

```dotenv
BILLING_POINTS_ENABLED=true
BILLING_POINTS_CHECKOUT_ENABLED=true
BILLING_POINTS_INTENT_TTL_MINUTES=30
BILLING_MERCADOPAGO_POINTS_ACCESS_TOKEN=<token privado propio de Puntos>
BILLING_MERCADOPAGO_POINTS_COLLECTOR_ID=<vendedor>
BILLING_MERCADOPAGO_POINTS_APPLICATION_ID=<aplicación de Puntos>
BILLING_MERCADOPAGO_POINTS_NOTIFICATIONS_SECRET=<secret HMAC propio>
BILLING_MERCADOPAGO_POINTS_BACK_URL=https://TU-FRONTEND/points/return
BILLING_MERCADOPAGO_POINTS_LIVE_MODE=<true o false según cuenta y pagos>
BILLING_MERCADOPAGO_POINTS_TIMEOUT_MS=10000
POINT_PURCHASE_RATE_LIMIT_MAX_ATTEMPTS=5
POINT_PURCHASE_RATE_LIMIT_WINDOW_SECONDS=60
```

Los valores entre `<...>` son marcadores explicativos, no configuración válida.
No reutilizar token ni secret de Premium. `LIVE_MODE=false` no transforma una
cuenta real en una cuenta de prueba. Premium conserva sus variables y retorno
`https://TU-FRONTEND/premium/success`; ninguna redirección confirma pagos.

En Mercado Pago Developers, configurar manualmente las dos aplicaciones:

- Premium: `https://TU-API/billing/webhooks/mercadopago`.
- Puntos: `https://TU-API/billing/webhooks/mercadopago/points`.

Ambas rutas exactas llegan por Caddy al listener HMAC 4061. Las demás APIs pasan
por Gateway/JWT; no publicar 4060, 4061 ni PostgreSQL en el host productivo.
Para pausar nuevas compras sin perder pagos en curso, mantener Puntos habilitado
y poner únicamente `BILLING_POINTS_CHECKOUT_ENABLED=false`.

Antes de desplegar, con las ramas y secretos ya preparados:

```bash
docker compose -f docker-compose.prod.yml config --quiet
bash scripts/deploy.sh --check
```

Estos comandos no despliegan. Solo en una ventana autorizada ejecutar el deploy
documentado más abajo. Mantener un backup protegido y las revisiones anteriores;
no borrar volúmenes ni revertir migraciones para hacer rollback.

## Arquitectura y límites

- `postgres` es la instancia compartida existente y conserva su volumen `pg_data`.
  `billing-db` reutiliza `scripts/provision-billing-db.sh`: crea, si faltan,
  la base `discordia_billing` y el usuario `billing`, sin privilegios administrativos.
  Funciona con volúmenes nuevos y ya inicializados; no depende de initdb.
  Un advisory lock serializa ejecuciones; un owner ajeno o un rol privilegiado
  provocan rechazo. No modifica otras bases, roles ni contraseñas existentes.
- `billing-migrate` usa el target `migrations` del Dockerfile de Billing:
  `prisma migrate deploy` y seed idempotente del catálogo. Solo recibe la URL de
  Billing. Repetirlo conserva pagos, suscripciones, períodos e IDs del catálogo.
- `billing` usa el target `runtime`, usuario no-root del Dockerfile, red `discordia`,
  reinicio `unless-stopped` y 30 s de gracia para SIGTERM. Espera al job exitoso.
  El worker de notificaciones, renovaciones y cancelaciones corre dentro del mismo
  proceso, con sus leases persistentes existentes; no hay worker adicional.
- Gateway usa `BILLING_SERVICE_URL=http://billing:4060`, exige JWT e inyecta identidad.
  Caddy desvía solo las rutas **exactas** `/billing/webhooks/mercadopago` y
  `/billing/webhooks/mercadopago/points` a `billing:4061`.
  No quita prefijos ni reescribe body, query, `X-Signature` o `X-Request-Id`.
  El resto de `/billing/*` pasa por Gateway. El listener público no sirve el API privado.
- No hay `ports` en Billing ni PostgreSQL. `expose` no publica puertos al host.
  Caddy mantiene sus puertos 80/443. Mantener también 4060/4061/5432 cerrados en
  el Security Group y no agregar forwards manuales.
- Producción fuerza `MERCADOPAGO_NOTIFICATIONS_MODE=webhook`; no admite un fallback
  accidental a IPN. Las firmas, replay window y verificación financiera siguen en Billing.
  No se añade RabbitMQ: Billing todavía no tiene un relay/publisher activo.
- Gateway y Caddy no dependen del arranque de Billing: una caída de Premium no debe
  impedir arrancar el resto de la API. El deploy sí exige que Billing esté healthy.

Puntos comparte esa misma base/rol y el proceso de Billing; no agrega servicios ni
bases. Su configuración es opt-in, con aplicación/token/HMAC independientes de
Premium. [Variables, workers, límites Redis y despliegue de Puntos](billing-points.md).
El healthcheck verifica también la ruta de Puntos cuando está habilitada.

No apuntar a la base independiente de Billing ni importar automáticamente sus
pagos o suscripciones. Su volumen y datos permanecen intactos. No ejecutar ambos
runtimes con la misma cuenta MP sin decidir antes cuál procesa cada suscripción.

### Deuda de seguridad existente

Users/Servers/Notifications conservan sus credenciales actuales. El usuario inicial
de PostgreSQL es administrador y puede acceder a Billing pese a REVOKE PUBLIC.
Además, algunos servicios reciben el `.env` completo por `env_file`, como ya ocurría
en Infra. El rol nuevo restringe Billing, pero no aísla completamente un servicio
antiguo comprometido. Separar esas credenciales y reducir la distribución del `.env`
requiere otra entrega. Proteger `.env` con permisos 600 y no publicar `compose config`
completo, `docker inspect` de entornos ni logs de secretos.

## Variables que debe configurar el operador

Agregar al `.env` productivo existente los campos de `.env.prod.example` (también
presentes en `.env.example`). **No copiar el ejemplo por encima del `.env` actual.**

| Variable                                   | Valor / origen                                                                                                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BILLING_DB_PASSWORD`                      | Secreto exclusivo, preferiblemente `openssl rand -hex 32`. No reutilizar el password administrativo.                                                       |
| `BILLING_DATABASE_URL`                     | `postgresql://billing:${BILLING_DB_PASSWORD}@postgres:5432/discordia_billing`. Si no se usa hex, percent-encode del password en la URL.                    |
| `BILLING_MERCADOPAGO_ACCESS_TOKEN`         | Access token privado del vendedor/aplicación correctos, nunca una public key.                                                                              |
| `BILLING_MERCADOPAGO_NOTIFICATIONS_SECRET` | Secret HMAC de esa aplicación MP, compatible con el mínimo validado por Billing (32 caracteres). No generar uno arbitrario distinto del configurado en MP. |
| `BILLING_MERCADOPAGO_COLLECTOR_ID`         | ID numérico de la cuenta vendedora esperada.                                                                                                               |
| `BILLING_MERCADOPAGO_LIVE_MODE`            | `true` para cobros reales; `false` solo para un entorno de prueba coherente. No se infiere de NODE_ENV.                                                    |
| `BILLING_MERCADOPAGO_BACK_URL`             | Retorno HTTPS a Web, por ejemplo `https://discordia-web.pages.dev/premium/success`. No activa Premium.                                                     |
| `BILLING_MERCADOPAGO_TIMEOUT_MS`           | Opcional, 10000 ms por defecto; Billing valida su rango.                                                                                                   |

`API_DOMAIN`, JWT, PostgreSQL y demás variables existentes se mantienen. No hay
`BILLING_WEBHOOK_PORT` publicado en producción ni valores `VITE_*` con secretos.
`GIT_SHA_BILLING` lo exporta deploy.sh; no completarlo a mano.

Cambiar `BILLING_DB_PASSWORD` en `.env` **no rota** el password de un rol existente.
El provisionador comprueba la conexión y falla si no coincide. Una rotación requiere
un procedimiento administrativo explícito, coordinado con la URL y el runtime.

## Requisitos previos y activación (no ejecutados por esta implementación)

1. Publicar/revisar esta versión de Infra en la rama elegida en `deploy/branches.conf`.
   Billing se agrega desde `dev` con `billing-migrate billing`; los demás repos
   conservan sus ramas del manifiesto. Clonar `discordia-billing` como carpeta
   hermana. Todos deben estar limpios y en la rama declarada antes del deploy.
2. Confirmar que la rama de Gateway a desplegar contiene `billingProxy`,
   `BILLING_SERVICE_URL`, identidad JWT y el rechazo de `/billing/webhooks`.
   La implementación está en `feat/billing` del checkout inspeccionado; si aún no
   está integrada en `dev`, publicarla allí antes del deploy (o acordar expresamente
   otra rama en el manifiesto). El preflight aborta si el proxy falta. No cambia ramas.
3. Completar los secretos reales de `.env` por el mecanismo habitual del servidor;
   no guardarlos en Git. Comprobar contraseña/URL, cuenta MP y dominio de retorno.
4. Guardar backup del PostgreSQL compartido y, si ya existe, un `pg_dump -Fc` de
   `discordia_billing`. Guardar los SHAs e IDs/tags de imágenes y Caddyfile anteriores
   en una ubicación restringida para rollback. No rotar claves ajenas ni borrar volúmenes.
5. Revisar DNS de `API_DOMAIN`, certificado HTTPS y conectividad saliente a MP.
   Configurar en la aplicación de Mercado Pago el webhook estable:

   ```text
   https://<API_DOMAIN>/billing/webhooks/mercadopago
   ```

   No usar ngrok en producción. Confirmar que los eventos reales de Suscripciones
   llegan firmados con el secret elegido. No sustituir la validación HMAC por JWT
   ni habilitar IPN para lograr un 200.

6. Desde Infra, en la ventana de despliegue autorizada:

   ```bash
   scripts/deploy.sh --check
   scripts/deploy.sh --timeout 900
   ```

   El segundo comando sí hace pull, construye y arranca recursos. `billing-db` y
   `billing-migrate` deben terminar en 0 antes de iniciar el runtime. Si un job
   falla, revisar y corregir; no usar `db push`, `migrate reset` ni `down -v`.
   El script valida y recarga Caddy tras los healthchecks, incluso si el contenedor
   ya estaba corriendo. No es necesario reiniciar PostgreSQL para agregar la base.

   El preflight también rechaza una URL que use el administrador de PostgreSQL,
   otra base o un host distinto de `postgres`, antes de ejecutar migraciones.

## Verificaciones posteriores sin operaciones financieras

```bash
docker compose -f docker-compose.prod.yml config --services
docker compose -f docker-compose.prod.yml ps -a billing-db billing-migrate billing
docker compose -f docker-compose.prod.yml logs --tail=80 billing-db billing-migrate billing
docker compose -f docker-compose.prod.yml exec billing node -e "Promise.all(['/livez','/readyz'].map(async p => {const r=await fetch('http://127.0.0.1:4060'+p); console.log(p,r.status)}))"
docker compose -f docker-compose.prod.yml exec caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
```

- API interna: `/livez` comprueba el proceso; `/readyz` consulta PostgreSQL/tablas,
  no Mercado Pago. El healthcheck además comprueba que 4061 atienda GET con 405.
  Un healthcheck verde no certifica credenciales MP, pagos ni delivery del proveedor.
- Por HTTPS: `/billing/plans` sin JWT debe dar 401; con JWT válido debe devolver
  el catálogo. `/billing/me/premium/benefits` debe devolver solo los beneficios
  de esa identidad. Headers `x-user-id` del navegador no deben suplantarla.
- Un POST sin firma a la ruta exacta del webhook debe dar 401
  `INVALID_NOTIFICATION_AUTHENTICATION`, no 502. GET da 405.
  Rutas vecinas o `/billing/webhooks/mercadopago/` no usan el bypass y dan 404
  mediante Gateway. No pegar secretos reales en terminal/logs para fabricar firmas.
- Verificar el delivery real firmado en el panel MP cuando corresponda. Recibir
  200 significa recepción durable, no activación automática: inspeccionar pagos y
  períodos confirmados con `premium:inspect` antes de asumir beneficios.
- Revisar logs estructurados de Billing por `requestId`, código y operación; no
  habilitar access logs con cuerpos/cabeceras de webhook. Vigilar retries/bloqueos
  de reconciliación, reinicios, disco y backlog. El deploy conserva los labels SHA.
- Mantener el reloj del host sincronizado: HMAC tiene ventana temporal. La caída
  de MP no debe habilitar Premium; se mantienen los mecanismos actuales de retry.
- No probar checkout/cancelación para verificar salud: son operaciones financieras.

## Rollback

No hay downgrade automático ni borrado de datos. Aplicar las migraciones de la
versión de Billing seleccionada mediante `migrate deploy`. Después de aceptar nuevas operaciones, **no
restaurar un backup antiguo sobre pagos/períodos nuevos** para volver código atrás.

- Fallo de configuración/aprovisionamiento: corregir `.env` o permisos y repetir
  el deploy. El provisionador no adopta bases ajenas ni rota contraseñas. No usar
  reset para resolverlo.
- Primera activación: si es necesario retirar Billing, detener **solo** `billing`
  (`docker compose -f docker-compose.prod.yml stop billing`). Preservar su base,
  jobs e inbox. Los callbacks pueden recibir 502 hasta reactivarlo; MP y la
  reconciliación deberán recuperar lo pendiente. El resto de la API no depende de
  su arranque. Retirar la ruta nueva con el Caddyfile anterior, validar y recargar
  si se decide volver completamente a la configuración previa.
- Actualización con una imagen previa de Billing: usar un tag/ID guardado y
  compatible con el schema actual. Por ejemplo, un override operativo temporal:

  ```yaml
  services:
    billing:
      image: discordia-billing:rollback-SHA_GUARDADO
  ```

  ```bash
  docker compose -f docker-compose.prod.yml -f /ruta/restringida/rollback.yml up -d --no-build --no-deps billing
  ```

  No ejecutar migraciones inversas ni volver a correr jobs de otra versión a
  ciegas. Volver a imágenes/configuración de Gateway y Caddy solo si fueron
  cambiadas y la versión anterior es compatible. Validar/reload de Caddy igual
  que en el deploy. Revisar estados inciertos con el inspector read-only antes
  de autorizar reconciliaciones con escrituras.

Detener Billing pausa sus workers; restaurarlos es parte del rollback o la
recuperación. Las suscripciones remotas no se cancelan por detener un contenedor.

## Pruebas aisladas disponibles

Requieren Node, Docker/Compose v2 y los repos hermanos; no necesitan `.env` real.

```bash
node --test test/billing-production.test.mjs
sh scripts/test-billing-database.sh
sh scripts/test-billing-production.sh
```

La primera valida Compose, dependencias, secretos obligatorios, privacidad de
puertos, manifiesto y scripts con datos ficticios. La segunda verifica el SQL
idempotente sobre PostgreSQL tmpfs. La tercera construye los Dockerfiles existentes
y arranca solo PostgreSQL tmpfs, Redis, Billing, Gateway y Caddy en un proyecto
único, sin puertos publicados ni salida de red. Usa el **Caddyfile productivo**
con dominios HTTP de prueba (sin solicitar certificados), comprueba JWT, HMAC,
URLs exactas, migraciones/seed repetidos y preservación de otra base de prueba.
Al terminar elimina únicamente ese proyecto/volúmenes temporales. No comprueba
DNS, TLS de AWS ni credenciales o cobros reales de MP.
