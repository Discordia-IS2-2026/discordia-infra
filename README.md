# Discordia Infra

## Desarrollo local

### Ajustes administrativos de puntos

Compose local y productivo incluyen la conexión privada Billing → Users,
JWT compartido, revocación Redis y cuota Gateway de 5 ajustes/minuto por staff.
Los ejemplos habilitan BILLING_STAFF_POINTS_ENABLED=true: completar antes
INTERNAL_SERVICE_TOKEN (mínimo 32 caracteres) y verificar JWT_SECRET de al menos
32 caracteres. Un `.env` anterior sin flag mantiene la función deshabilitada.
No hay nuevas bases ni cambios de pagos. Users local queda solo en loopback y
Caddy bloquea `/internal/*` en producción.

Ver [configuración, pruebas y activación segura](docs/billing-staff-points.md).

### Premium / Billing integrado (local)

Puntos también está integrado en los Compose local/productivo: catálogo automático,
misma base `discordia_billing`, credenciales MP independientes y rate limiting Redis.
Ver [configuración y operación de Puntos](docs/billing-points.md) antes de habilitar
`BILLING_POINTS_ENABLED` y `BILLING_POINTS_CHECKOUT_ENABLED` (ambos false por defecto).

También se necesita el repositorio hermano `discordia-billing`. El Compose local
incluye `billing-db` (aprovisionamiento), `billing-migrate` y `billing`. Reutiliza
PostgreSQL y su volumen `pg_data`, con base `discordia_billing` y rol `billing`
restringido. No cambia las credenciales de los otros servicios. El administrador
compartido sigue pudiendo acceder: es deuda de aislamiento, no una garantía de
separación total. Ver [ADR](docs/adr/0001-local-billing-postgres.md).

Si ya tenés `.env.local`, incorporar las variables `BILLING_*` del ejemplo sin
sobrescribir tus valores actuales. Para catálogo y consulta local, las credenciales
MP pueden quedar todas vacías; checkout/cancelación no estarán disponibles.

```bash
docker compose --env-file .env.local config --quiet
docker compose --env-file .env.local up -d --build
docker compose --env-file .env.local ps -a billing-db billing-migrate billing
docker compose --env-file .env.local exec billing node -e "fetch('http://127.0.0.1:4060/readyz').then(async r=>console.log(r.status,await r.json()))"
```

`billing-db` y `billing-migrate` deben terminar `Exited (0)`; Billing debe quedar
healthy. Los scripts funcionan también con PostgreSQL inicializado: **no borrar
volúmenes** ni depender de volver a ejecutar initdb. Si la base/rol ya existe con
ownership inseguro, el aprovisionamiento falla para que se revise, sin apropiarlo.
Cambiar la contraseña del ejemplo no rota una existente: se requiere una operación
administrativa explícita y actualizar la URL con la contraseña codificada.

Web consume el servicio real por defecto. Configurar en `discordia-web/.env`:

```dotenv
VITE_API_URL=http://localhost:3000
VITE_PREMIUM_SOURCE=api
```

Iniciar Web con `npm run dev`, autenticar una cuenta y abrir el modal Premium
(diamante o botón Premium del perfil). Debe mostrar el plan mensual ARS 9999.99
del seed; no el catálogo ficticio. La consulta de beneficios viene de Billing,
nunca de parámetros de retorno. También puede verificarse sin operaciones financieras:

```bash
curl http://localhost:3000/billing/plans -H 'Authorization: Bearer JWT_DE_LA_CUENTA'
curl http://localhost:3000/billing/me/premium/benefits -H 'Authorization: Bearer JWT_DE_LA_CUENTA'
```

Sin JWT debe devolver 401. No hay puerto privado 4060 publicado en este Compose.
El Gateway no espera la salud de Billing para arrancar el resto de Discordia.

Para habilitar checkout/verificación usar una cuenta MP de prueba y completar todas
las variables `BILLING_MERCADOPAGO_*`. `BACK_URL` debe ser HTTPS, controlada por la
aplicación y apuntar a `/premium/success` de la Web. El túnel del callback es distinto:

```bash
ngrok http 4061
```

Su destino público es `https://TU_TUNEL/billing/webhooks/mercadopago`. Si hay otro
runtime ocupando 4061, usar `BILLING_WEBHOOK_PORT=4062` y apuntar ngrok a 4062.
El Gateway devuelve 404 para callbacks; la firma/token se valida en el listener.
No publicar 4060 ni configurar un bypass de JWT. Los secretos no llevan prefijo VITE.

La creación y cancelación desde la UI **sí mutan Mercado Pago** cuando se configuran
credenciales. No son verificaciones de salud ni pruebas inocuas. En esta integración
los tests usan proveedores simulados y no realizan esas operaciones reales.

La base independiente del Compose de Billing (`localhost:5460`) permanece intacta.
Esta es una base diferente y vacía inicialmente: no se transfieren pagos ni
suscripciones. No apuntar `BILLING_DATABASE_URL` a aquella base ni mezclar ambos
runtimes con la misma cuenta financiera sin decidir la fuente de verdad.
La configuración productiva también incluye Billing y el callback HTTPS de Caddy;
su activación es un despliegue explícito, no parte del inicio local. Ver
[operación de Billing en producción](docs/billing-production.md).

Prueba aislada del aprovisionamiento (crea y elimina solamente un PostgreSQL tmpfs):

```bash
sh scripts/test-billing-database.sh
sh scripts/test-billing-compose.sh
```

La segunda prueba construye imágenes reales y arranca únicamente PostgreSQL tmpfs,
Redis, Billing y Gateway en un proyecto descartable, sin publicar puertos y con
MP deshabilitado. Comprueba migraciones/seed con el usuario restringido, JWT y las
consultas Premium a través del Gateway; luego elimina solo ese proyecto de prueba.

Clonar los repositorios como carpetas hermanas de `discordia-infra`:
`discordia-gateway`, `discordia-users`, `discordia-media`, `discordia-servers`,
`discordia-messaging` y `discordia-notifications`. Para activar voz también se
necesita `discordia-voice`; para el bot de música, `discordia-music`.

Desde `discordia-infra`:

```bash
cp .env.local.example .env.local
docker compose --env-file .env.local config --quiet
docker compose --env-file .env.local up -d --build
docker compose --env-file .env.local ps
```

En PowerShell, el primer comando también se puede escribir
`Copy-Item .env.local.example .env.local`. Completá las credenciales SMTP solo si
necesitás probar el envío de correos. El resto del stack puede arrancar sin ellas.

El proyecto se llama `discordia-local` y tiene volúmenes propios. Los datos de
una instalación anterior con otro nombre de proyecto permanecen en sus volúmenes;
no se migran automáticamente ni se borran. PostgreSQL usa las credenciales de
desarrollo `discordia` / `discordia`; RabbitMQ usa `guest` / `guest`.

El Compose local configura endpoints de localhost y no usa Caddy ni requiere
dominios o certificados. Los puertos se publican en `127.0.0.1` por defecto:

| Servicio | URL |
| --- | --- |
| Gateway y API | http://localhost:3000 |
| Users | http://localhost:8000 |
| Media | http://localhost:8001 |
| Servers | http://localhost:4020 |
| Messaging / Socket.IO | http://localhost:4030 |
| Notifications | http://localhost:4040 |
| Bot de música (override) | http://localhost:4055 |
| RabbitMQ Web STOMP | ws://localhost:15674/ws |
| RabbitMQ Management | http://localhost:15672 |
| MinIO / consola | http://localhost:9000 / http://localhost:9001 |

Las migraciones se ejecutan antes de los servicios que las necesitan. Si se
actualiza el esquema de Cassandra, volver a ejecutar `messaging-migrate`:

```bash
docker compose --env-file .env.local run --rm messaging-migrate
```

El servicio `messaging-search-backfill` indexa automáticamente el historial tras
la migración, tanto en local como en producción. Guarda la finalización en
Cassandra (`message_search_jobs`): los siguientes arranques omiten el trabajo.
Si falla, reintenta hasta tres veces y solo registra la finalización al terminar.
La API no espera al backfill; los mensajes históricos van apareciendo en las
búsquedas mientras se indexan. Los mensajes nuevos y editados se indexan al guardar.

Después de actualizar estos repositorios, usar `up -d --build` para incluir el
nuevo job en la imagen. No requiere nuevas variables de entorno. `Exited (0)`
es el estado esperado del contenedor al completar o saltear el backfill.

Para ver su resultado:

```bash
docker compose --env-file .env.local logs messaging-search-backfill
```

Para forzar una nueva indexación, por ejemplo después de importar mensajes antiguos:

```bash
docker compose --env-file .env.local run --rm messaging-search-backfill node dist/jobs/backfill-search.js
```

En producción, reemplazar `--env-file .env.local` por `-f docker-compose.prod.yml`.
El control usa la base de datos, por lo que restaurar o importar historial después
del primer backfill requiere la ejecución manual. Si dos despliegues apuntan a la
misma base y arrancan a la vez, pueden indexar simultáneamente; las escrituras son
idempotentes.

`messaging-media-backfill` hace lo mismo para la galería multimedia del servidor
(imágenes, videos y archivos ya enviados): corre una vez con `--once`, deja la marca
`media-gallery-v1` en `message_search_jobs` y termina con `Exited (0)`. Los adjuntos
nuevos se indexan al enviarse. Para forzarlo:

```bash
docker compose --env-file .env.local run --rm messaging-media-backfill node dist/jobs/backfill-media-gallery.js
```

### Frontend

Desde `discordia-web`, usar `.env.example` como referencia para su `.env` y
ejecutar `npm install` y `npm run dev`. La API debe apuntar a
`http://localhost:3000`; RabbitMQ Web STOMP a `ws://localhost:15674/ws`.
Mobile utiliza `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_MESSAGING_URL` y
`EXPO_PUBLIC_RABBITMQ_WS_URL`. Para un celular físico, usar la IP LAN de la PC
en lugar de localhost y configurar `LOCAL_BIND_ADDRESS=0.0.0.0` en `.env.local`.
Las bases de datos y las consolas administrativas permanecen en localhost.
Ajustar también las URLs públicas de MinIO, los orígenes de CORS si el navegador
usa una dirección LAN, y las variables de LiveKit si se activa voz.

### Web Push opcional

Los dos Compose pasan `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y `VAPID_SUBJECT`
a Notifications. Generar el par con `npx web-push generate-vapid-keys` y completar
las tres variables en `.env.local` para desarrollo o `.env` para producción.
Si faltan, el resto de las notificaciones funciona con push deshabilitado.

### Voz opcional

El stack arranca sin `voice` ni `livekit`. Para activarlos, establecer
`COMPOSE_PROFILES=voice` en `.env.local` o ejecutar:

```bash
docker compose --env-file .env.local --profile voice up -d --build
```

Esto usa LiveKit local, con su API en `ws://localhost:7880`. Voice conserva el
puerto interno 4040 y se publica en http://localhost:4041; Notifications usa el
4040 del host. El webhook local va directamente de LiveKit a Voice, según
`livekit/livekit.yaml`. Para probar desde un celular, configurar también
`LIVEKIT_NODE_IP` y `LIVEKIT_PUBLIC_URL` con la IP LAN de la PC.

Desactivar un perfil no detiene contenedores existentes. Para detener voz:

```bash
docker compose --env-file .env.local --profile voice stop voice livekit
```

### Bot de música opcional

El bot de `discordia-music` vive en un override aparte para no obligar a todos a
construirlo: `docker-compose.music.yml`. Corre con `network_mode: host` para que
el WebRTC de LiveKit funcione en una sola máquina y alcanza el resto del stack
por `localhost`; el gateway lo encuentra en `http://host.docker.internal:4055`.

```bash
docker compose --env-file .env.local -f docker-compose.yml \
  -f docker-compose.music.yml --profile voice up -d --build
```

Variables específicas en `.env.local` (o en el `.env` que uses):

| Variable | Uso |
| --- | --- |
| `MUSIC_BOT_NAME` | Nombre de la cuenta del bot (default `MusicBot`). |
| `MUSIC_BOT_EMAIL` | Email de la cuenta; se registra sola si no existe. |
| `MUSIC_BOT_PASSWORD` | Password del bot (mínimo 8, mayúscula, minúscula y número). |
| `MUSIC_BOT_INVITE_CODE` | Opcional: invita al bot a ese servidor al arrancar. |
| `MUSIC_YTDLP_DIR` | Opcional: directorio del host con `cookies.txt` para YouTube (default `./secrets/ytdlp`). |

En local, YouTube suele andar sin más porque la IP es residencial; si la red lo
bloquea, el procedimiento es el mismo que en producción (abajo, "YouTube desde el
servidor").

También se puede iniciar todo desde `discordia-music` con `./scripts/dev-up.sh`,
que prepara esas variables y usa el mismo override.

Con el bot levantado, la Web puede agregarlo a un servidor con la acción
**Invitar bot de música** de la barra lateral: crea una invitación con tu usuario
y llama `POST /music/join` por el gateway. Si el bot no está corriendo, el modal
muestra el código para configurarlo como `MUSIC_BOT_INVITE_CODE` y reiniciarlo.
El gateway propaga `INTERNAL_SERVICE_TOKEN` como `x-internal-token`; el bot lo
valida solo si está configurado, así que en local puede quedar vacío.

## Producción

`.env.example` y `.env.prod.example` contienen la misma configuración de producción,
compatible con `docker-compose.prod.yml` y Caddy. Copiar una de ellas a `.env`,
completar los valores `CHANGE_ME` y los dominios públicos. El Compose carga ese
`.env` tanto para interpolar variables como para los servicios que usan `env_file`.
Su configuración no depende de `.env.local`.

Billing usa `billing-db` → `billing-migrate` → `billing` en el PostgreSQL compartido.
Configurar los nuevos valores `BILLING_*` del ejemplo **sin reemplazar el `.env`
existente**. No se publican 4060, 4061 ni 5432: el API privado va por Gateway y
solo las rutas exactas `/billing/webhooks/mercadopago` y
`/billing/webhooks/mercadopago/points` van de Caddy al listener HMAC 4061.
El procedimiento, backups, rollback y pruebas están en
[docs/billing-production.md](docs/billing-production.md).

```bash
cp .env.prod.example .env
scripts/deploy.sh --check
scripts/deploy.sh
```

Para desplegar, usar siempre `scripts/deploy.sh` (ver "Deploy"), no
`docker compose up` a mano.

Para activar voz con LiveKit Cloud, completar las cuatro variables `LIVEKIT_*`
y establecer `COMPOSE_PROFILES=voice` en `.env`, o agregar `--profile voice` al
comando de Compose. Configurar en LiveKit Cloud el webhook
`https://<API_DOMAIN>/voice/webhooks/livekit`.

### Bot de música en producción

El compose de producción incluye el servicio `music` (`../discordia-music`) y el
Gateway lo alcanza por `http://music:4055`; no se publica ningún puerto extra. Se
levanta con el comando habitual:

```bash
sudo docker compose -f docker-compose.prod.yml up -d --build
```

Antes hay que completar en `.env` las credenciales de la cuenta del bot:

```dotenv
MUSIC_BOT_NAME=MusicBot
MUSIC_BOT_EMAIL=musicbot@tu-dominio
MUSIC_BOT_PASSWORD=UNA_CONTRASEÑA_PROPIA
# Opcional: invitación para unirlo a un servidor al arrancar.
MUSIC_BOT_INVITE_CODE=
```

`MUSIC_BOT_EMAIL` y `MUSIC_BOT_PASSWORD` son obligatorias: `docker compose config`
falla si faltan, para no levantar un bot sin cuenta. La cuenta se registra sola
la primera vez y conserva la contraseña en arranques siguientes. Si se usa
`scripts/deploy.sh`, `deploy/branches.conf` ya incluye `discordia-music`, por lo
que también hace pull, build y verificación de esa imagen.

El bot arranca aunque el perfil `voice` esté inactivo, pero para reproducir audio
hay que activarlo (`COMPOSE_PROFILES=voice`) igual que para el resto de la voz.
La Web lo invita con **Invitar bot de música**: crea la invitación y llama
`POST /music/join` por el Gateway. Si el bot no está disponible, el modal muestra
el código para configurarlo como `MUSIC_BOT_INVITE_CODE` y reiniciarlo.

#### YouTube desde el servidor

Desde la IP del EC2, YouTube responde `Sign in to confirm you're not a bot` a
`yt-dlp` sin sesión iniciada: el bot entra al canal de voz pero no puede resolver
ni reproducir nada. Se destraba con cookies de una cuenta descartable (o un proxy
residencial).

Las cookies van en un archivo que **no se commitea**:

```bash
mkdir -p ~/discordia/discordia-infra/secrets/ytdlp
# copiar ahí cookies.txt en formato Netscape (ver discordia-music/docs/youtube.md)
chmod 600 ~/discordia/discordia-infra/secrets/ytdlp/cookies.txt
sudo docker compose -f docker-compose.prod.yml up -d --force-recreate music
```

El compose monta `${MUSIC_YTDLP_DIR:-./secrets/ytdlp}` en `/data/ytdlp` (sólo
lectura) y exporta `YTDLP_COOKIES_FILE=/data/ytdlp/cookies.txt`. Si el archivo no
existe el bot igual arranca y lo avisa en el log. Las cookies caducan cada
algunas semanas: se reemplaza el archivo y se reinicia el servicio, sin rebuild.
Alternativa paga: `YTDLP_PROXY=socks5://…` en `.env`.

Procedimiento completo (crear la cuenta, exportar, renovar, diagnosticar) en
[`discordia-music/docs/youtube.md`](../discordia-music/docs/youtube.md).

## Deploy

En el servidor (EC2), todos los repos son carpetas hermanas en `~/discordia/` y el
deploy se hace **siempre** con el script, desde `discordia-infra`:

```bash
cd ~/discordia/discordia-infra
git pull --ff-only            # solo la primera vez que llega el script
scripts/deploy.sh             # deploy completo
scripts/deploy.sh --check     # solo verificar, sin pull ni contenedores
scripts/deploy.sh --timeout 900
```

Hacer `git pull` de los repos sin rebuildear deja corriendo código viejo y sin
migraciones. El script evita ese estado:

1. **Repos** ([`deploy/branches.conf`](deploy/branches.conf): repo, rama y servicios del
   compose que se buildean desde él). Cada repo tiene que estar en su rama y sin
   cambios locales; después `git fetch` + `git pull --ff-only`. Si algo falla,
   aborta **antes de tocar contenedores**. Los repos sin servicios (`-`: web y
   backoffice, en Cloudflare Pages) también se verifican y actualizan, pero no se
   despliegan desde acá. Si el pull trae un `deploy.sh` nuevo, se ejecuta ese.
2. **Configuración.** Aborta si `.env` tiene `CHANGE_ME`. Avisa de variables que el
   compose usa sin valor por defecto y están vacías, y lista las opcionales vacías
   (por ejemplo VAPID, push deshabilitado). Valida `docker compose config`, que
   falla (y aborta el deploy) si falta una variable obligatoria marcada con
   `${VAR:?...}`, como `TOTP_ENCRYPTION_KEY`.
   Verifica que messaging aplique sus migraciones al arrancar.
   Verifica los targets/migraciones/seed de Billing y que Gateway incluya su proxy.
3. **Build y up:** `docker compose -f docker-compose.prod.yml up -d --build --remove-orphans`.
   Cada imagen guarda el commit en el label `org.opencontainers.image.revision`
   (el script exporta `GIT_SHA_<REPO>`).
4. **Salud.** Espera a que todos los servicios estén healthy y que los jobs
   (`*-migrate`, backfill) terminen con 0. Timeout: `--timeout` o
   `DEPLOY_HEALTH_TIMEOUT` (600 s por defecto). Si alguno no llega, muestra sus
   últimos logs (`DEPLOY_LOG_LINES`, 80 por defecto) y sale con error, sin bajar nada.
   Valida y recarga Caddy para aplicar las rutas del archivo montado aun cuando
   su contenedor no fue recreado.
5. **Commits.** Compara el label de cada contenedor con el HEAD de su repo y avisa
   si no coinciden.
6. **Resumen:** repo, rama, commit desplegado y servicios.

Nunca usa `down -v` ni borra volúmenes. Si un deploy falla, los contenedores quedan
como estaban: corregir y volver a correr el script.

Para ver qué commit corre cada servicio:

```bash
docker inspect -f '{{.Name}} {{index .Config.Labels "org.opencontainers.image.revision"}}' $(docker compose -f docker-compose.prod.yml ps -q)
```

Para cambiar qué rama se despliega de un repo (por ejemplo voice), editar
`deploy/branches.conf`. Para un repo o servicio nuevo, agregarlo ahí y en el compose.

El manifiesto actual despliega todos los repositorios desde `dev`. Antes de
ejecutar el script, cada repositorio debe estar en esa rama y sin cambios locales.
Los cambios de incidentes y métricas ya están integrados en `dev`: gateway delega
`/platform/*` a notifications, que persiste los incidentes en Cassandra, y servers
consulta el endpoint de actividad de messaging. No se necesita un manifiesto temporal.

### Migraciones

Cada servicio con base aplica sus migraciones antes de atender tráfico:

| Servicio | Base | Cómo |
| --- | --- | --- |
| users | PostgreSQL (`discordia`) | `alembic upgrade head` en su `entrypoint.sh` |
| servers | PostgreSQL (`discordia_servers`) | job `servers-migrate` (`prisma migrate deploy`) antes de `servers` |
| notifications | PostgreSQL (`discordia_notifications`) | job `notifications-migrate` (crea la base + `prisma migrate deploy`) |
| billing | PostgreSQL (`discordia_billing`, rol restringido) | `billing-db` idempotente y job `billing-migrate` (migraciones Prisma + seed), antes del runtime |
| messaging | Cassandra | el propio servicio al arrancar: `db/schema.cql` + `db/migrations/` (ver `db/README.md` de messaging) |

En producción ya no existe `messaging-migrate`: messaging crea el keyspace, aplica
el schema y las migraciones pendientes (por ejemplo, las columnas de menciones) y
las registra en `schema_migrations`. Ya no hace falta correr `ALTER TABLE` a mano.
Requiere la versión de messaging con ese runner (`feat/cassandra-migrations`);
`deploy.sh` no despliega sin ella. El Compose local (`docker-compose.yml`) todavía
usa `messaging-migrate`.

### Verificación en dos pasos (`TOTP_ENCRYPTION_KEY`)

discordia-users cifra el secreto TOTP del 2FA de cada usuario con una clave Fernet,
`TOTP_ENCRYPTION_KEY`. **Users no arranca sin ella.**

- **Local:** no hay que hacer nada. El compose y `.env.local.example` traen una
  clave de desarrollo (la misma que el `.env.example` de discordia-users).
- **Producción:** es **obligatoria**. Generarla una sola vez y cargarla en `.env`:

  ```bash
  python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
  ```

  Si falta o está vacía, `docker compose config` falla con un mensaje claro y
  `scripts/deploy.sh` aborta sin tocar contenedores.
- **No perderla ni cambiarla:** si se pierde, nadie con 2FA activo puede volver a
  entrar con su app autenticadora (solo con sus códigos de recuperación). Guardar
  una copia segura fuera del servidor.

### Imágenes de servidor (`MEDIA_PUBLIC_BASE_URL`)

discordia-servers solo acepta íconos y banners de servidor cuya URL empiece con
`MEDIA_PUBLIC_BASE_URL`, la base de las URLs públicas que devuelve media
(`STORAGE_PUBLIC_BASE_URL`). Cualquier otra URL recibe **400**.

- **Local:** no hay que hacer nada. El compose le pasa a servers el mismo valor que
  a media (`LOCAL_STORAGE_PUBLIC_BASE_URL`, por defecto
  `http://localhost:9000/discordia-media`).
- **Producción:** es **obligatoria** y tiene que ser **igual** a
  `STORAGE_PUBLIC_BASE_URL` del `.env`. Si falta, `docker compose config` falla y
  `scripts/deploy.sh` aborta sin tocar contenedores. Si difiere, servers arranca
  pero rechaza todas las imágenes nuevas.

### Token entre servicios

`INTERNAL_SERVICE_TOKEN` queda **vacío** por ahora. Si se define, servers exige
`x-internal-token` en `/internal/*`, y messaging todavía no lo manda al verificar
membresía ni al resolver menciones, así que enviar mensajes fallaría con 401.
