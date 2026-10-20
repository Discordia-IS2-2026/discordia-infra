# Discordia Infra

## Desarrollo local

Clonar los repositorios como carpetas hermanas de `discordia-infra`:
`discordia-gateway`, `discordia-users`, `discordia-media`, `discordia-servers`,
`discordia-messaging` y `discordia-notifications`. Para activar voz también se
necesita `discordia-voice`.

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

## Producción

`.env.example` y `.env.prod.example` contienen la misma configuración de producción,
compatible con `docker-compose.prod.yml` y Caddy. Copiar una de ellas a `.env`,
completar los valores `CHANGE_ME` y los dominios públicos. El Compose carga ese
`.env` tanto para interpolar variables como para los servicios que usan `env_file`.
Su configuración no depende de `.env.local`.

```bash
cp .env.prod.example .env
docker compose -f docker-compose.prod.yml config --quiet
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
```

Para activar voz con LiveKit Cloud, completar las cuatro variables `LIVEKIT_*`
y establecer `COMPOSE_PROFILES=voice` en `.env`, o agregar `--profile voice` al
comando de Compose. Configurar en LiveKit Cloud el webhook
`https://<API_DOMAIN>/voice/webhooks/livekit`.

### Actualizar una base Cassandra existente

Antes de levantar la versión nueva de Messaging, comprobar las columnas de
mensajes:

```bash
docker compose -f docker-compose.prod.yml exec -T cassandra cqlsh -e "SELECT column_name, type FROM system_schema.columns WHERE keyspace_name = 'discordia_messaging' AND table_name = 'messages_by_channel';"
```

Ejecutar **solo los ALTER de las columnas que falten**, una vez por base:

```bash
docker compose -f docker-compose.prod.yml exec -T cassandra cqlsh -e "ALTER TABLE discordia_messaging.messages_by_channel ADD mentions set<uuid>;"
docker compose -f docker-compose.prod.yml exec -T cassandra cqlsh -e "ALTER TABLE discordia_messaging.messages_by_channel ADD mentioned_roles set<uuid>;"
docker compose -f docker-compose.prod.yml exec -T cassandra cqlsh -e "ALTER TABLE discordia_messaging.messages_by_channel ADD mentions_everyone boolean;"
```

`messaging-migrate` crea las tablas nuevas de búsqueda, pero `CREATE TABLE IF NOT
EXISTS` no agrega columnas a tablas existentes. El backfill del historial se
ejecuta después de esa migración. Las migraciones de PostgreSQL de Servers y
Notifications también se ejecutan antes de sus respectivos servicios.
