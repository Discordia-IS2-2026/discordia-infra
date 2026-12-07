# Configuración del servidor (SCRUM-53)

Contrato entre clientes, `discordia-media`, `discordia-servers` y los consumidores
de eventos para editar la configuración general de un servidor: nombre, ícono y
banner.

Flujo:

1. El cliente sube la imagen a media: `POST /media/presign` y después `PUT` a la
   URL firmada.
2. El cliente guarda la URL pública en servers: `PATCH /servers/{serverId}`.
3. servers persiste el cambio y publica `server.updated` en RabbitMQ.
4. notifications lo reemite por Socket.IO (`server.updated`, room
   `server:{serverId}`) y todos los miembros conectados lo ven en vivo.

Todas las rutas pasan por el gateway con el JWT normal (`Authorization: Bearer`);
el gateway inyecta `x-user-id` hacia servers.

---

## Media: purposes `server_icon` y `server_banner`

### POST `/media/presign`

#### Recibe

    {
      "purpose": "server_banner",
      "content_type": "image/png",
      "size_bytes": 482133
    }

| purpose | Formatos | Tamaño máximo |
|---|---|---|
| `server_icon` | `image/jpeg`, `image/png`, `image/webp` | 5 MB |
| `server_banner` | `image/jpeg`, `image/png`, `image/webp` | 5 MB |

#### Devuelve - 200

    {
      "upload_url": "https://storage/...firmada...",
      "public_url": "https://discordia-api.duckdns.org/discordia-media/server_banner/uuid.png",
      "object_key": "server_banner/uuid.png",
      "expires_in_seconds": 300
    }

`public_url` es lo único que se guarda en servers.

#### Errores

- `422` : Formato no soportado, por ejemplo
  `Formato no soportado para 'server_banner'. Permitidos: image/jpeg, image/png, image/webp`.
- `422` : Archivo mayor a 5 MB:
  `El archivo supera el máximo de 5 MB permitido para 'server_banner'`.
- `422` : `purpose` desconocido o cuerpo inválido (validación de FastAPI).

---

## Servers: editar servidor

### PATCH `/servers/{serverId}`

Edición parcial. Puede editar el owner o un miembro con un rol que tenga
`ADMINISTRATOR` (la misma regla que la administración de canales).

#### Recibe

Al menos uno de estos campos:

    {
      "name": "Nuevo nombre",
      "iconUrl": "https://discordia-api.duckdns.org/discordia-media/server_icon/uuid.png",
      "bannerUrl": null
    }

- `name`: entre 1 y 100 caracteres después de quitar los espacios externos
  (mismas reglas que al crear).
- `iconUrl` / `bannerUrl`: la `public_url` de media o `null` para quitar la
  imagen. La URL tiene que empezar con `MEDIA_PUBLIC_BASE_URL` seguido de `/`
  (ver [Almacenamiento de media](#almacenamiento-de-media-media_public_base_url));
  cualquier otra URL es `400`. Es la misma validación que el `iconUrl` del crear.
- Un campo ausente no se modifica. No se aceptan campos desconocidos.
- Si un campo es inválido no se guarda ninguno.
- El banner personalizado corresponde al nivel 2 de boost (15 boosts activos).
  Sin ese nivel, poner un banner nuevo responde `403` con
  `code: CUSTOM_BANNER_LOCKED`; quitarlo (`null`) siempre se permite. Al perder el
  nivel 2 servers quita el banner y publica `server.updated`.

#### Devuelve - 200

    {
      "id": "uuid",
      "name": "Nuevo nombre",
      "iconUrl": "https://discordia-api.duckdns.org/discordia-media/server_icon/uuid.png",
      "bannerUrl": null,
      "ownerId": "uuid",
      "createdAt": "2026-09-15T12:00:00.000Z",
      "updatedAt": "2026-10-29T15:00:00.000Z"
    }

Si los valores enviados son iguales a los actuales responde `200` sin guardar,
sin cambiar `updatedAt` y sin publicar evento.

#### Errores

Todos en formato Problem Details (`application/problem+json`).

- `400` : `serverId` no es UUID, JSON inválido, cuerpo vacío o con campos
  desconocidos, nombre vacío o de más de 100 caracteres, o `iconUrl`/`bannerUrl`
  que no es un string no vacío ni `null`.
- `400` : `iconUrl`/`bannerUrl` fuera del almacenamiento de media
  (`iconUrl must be a URL from the Discordia media service (<base>/...)`, ídem
  `bannerUrl`). No se guarda nada.
- `401` : Sin identidad.
- `403` : No es owner ni tiene `ADMINISTRATOR`, incluido quien no es miembro
  (`only the server owner or an administrator can edit the server`).
- `403` : Servidor suspendido por el staff (`server is suspended`).
- `404` : Servidor inexistente (`server not found`).
- `405` : Método no permitido (`Allow: PATCH, DELETE`).
- `413` : Cuerpo mayor a 16 KiB.
- `415` : `Content-Type` distinto de `application/json`.

---

## Almacenamiento de media (`MEDIA_PUBLIC_BASE_URL`)

servers solo persiste imágenes de servidor (`iconUrl` y `bannerUrl`, al crear y
al editar) que estén en nuestro almacenamiento de media. Para eso usa
`MEDIA_PUBLIC_BASE_URL`, obligatoria y validada al arrancar, que tiene que ser
igual al `STORAGE_PUBLIC_BASE_URL` de media (la base de cada `public_url`).

| Entorno | Valor |
|---|---|
| Local (`docker-compose.yml`) | `LOCAL_STORAGE_PUBLIC_BASE_URL`, por defecto `http://localhost:9000/discordia-media` |
| Producción (`docker-compose.prod.yml`) | `MEDIA_PUBLIC_BASE_URL` del `.env`, igual a `STORAGE_PUBLIC_BASE_URL` (hoy `https://discordia-api.duckdns.org/discordia-media`) |

La URL se acepta si, normalizada (host en minúsculas, puerto por defecto, `..`
resuelto), empieza con `<base>/` y nombra un objeto. Así no la evaden otro host,
otro puerto, un prefijo parecido (`…/discordia-media-evil/…`) ni `/../`.

## Servers: `bannerUrl` en las respuestas del servidor

`bannerUrl` (`string | null`) se agrega junto a `iconUrl` en:

- `POST /servers` (201): siempre `null`; al crear no se acepta banner (su
  `iconUrl` opcional sigue la misma regla de almacenamiento de media).
- `PATCH /servers/{serverId}` (200).
- `GET /servers/me`: cada elemento de `data`, por ejemplo

      {
        "id": "uuid",
        "name": "Mi servidor",
        "iconUrl": null,
        "bannerUrl": "https://discordia-api.duckdns.org/discordia-media/server_banner/uuid.webp",
        "ownerId": "uuid",
        "status": "active"
      }

No cambian `GET /servers/common/{userId}`, el preview de invitaciones, las
transferencias de ownership ni el listado del staff.

---

## Evento `server.updated`

Lo publica servers en el exchange `discordia.servers` (topic), con routing key
`server.updated`, mediante la outbox transaccional (entrega al menos una vez).
Solo se publica si el `PATCH` guardó algún cambio. Como el resto de los eventos
de servers, los campos del payload también van en la raíz del mensaje.

    {
      "serverId": "uuid",
      "name": "Nuevo nombre",
      "iconUrl": "https://discordia-api.duckdns.org/discordia-media/server_icon/uuid.png",
      "bannerUrl": null,
      "changedFields": ["name", "iconUrl"],
      "updatedBy": "uuid",
      "updatedAt": "2026-10-29T15:00:00.000Z",
      "eventId": "uuid",
      "type": "server.updated",
      "occurredAt": "2026-10-29T15:00:00.000Z",
      "payload": { "...": "los mismos campos del payload" }
    }

- `changedFields`: qué cambió esta edición (subconjunto de `name`, `iconUrl`,
  `bannerUrl`).
- `name`, `iconUrl`, `bannerUrl`: valores vigentes después de la edición.
- `updatedAt`: el `updatedAt` guardado del servidor, que sirve para ordenar.

Reglas para el consumidor:

- Deduplicar por `eventId`.
- Descartar un evento cuyo `updatedAt` no sea posterior al último aplicado para
  ese `serverId`.
- Aplicar el snapshot completo (`name`, `iconUrl`, `bannerUrl`), no solo los
  `changedFields`.

Consumidor: `discordia-notifications` (cola `discordia-notifications.servers`), que
lo reemite a los clientes por Socket.IO (ver la sección siguiente). Mientras ninguna
cola esté enlazada a `server.updated`, servers difiere la publicación con backoff,
igual que con cualquier evento sin ruta.

---

## Notifications: evento de socket `server.updated`

Así les llega el cambio en vivo a todos los miembros. Usa el socket de
notifications (path `/notifications/socket.io`, el mismo de `server.suspended`).

- **Evento:** `server.updated`.
- **Room:** `server:{serverId}`. Están los sockets de todos los miembros activos del
  servidor, aunque no lo tengan abierto, y nadie más. No mueve sockets de room.
- **Cuándo:** después del commit en notifications de un `server.updated` de servers.

#### Payload

    {
      "serverId": "uuid",
      "name": "Nuevo nombre",
      "iconUrl": "https://discordia-api.duckdns.org/discordia-media/server_icon/uuid.png",
      "bannerUrl": null,
      "updatedAt": "2026-10-29T15:00:00.000Z"
    }

- Trae el estado vigente completo, no solo lo que cambió (`changedFields` y
  `updatedBy` no se reenvían).
- `null` en `iconUrl` o `bannerUrl` significa que no hay imagen.
- `updatedAt` es el `Server.updatedAt` de servers, en ISO 8601 UTC.

#### Regla de descarte

- **En notifications:** se reemite solo si el `eventId` no estaba procesado y su
  `updatedAt` es posterior al último reemitido para ese servidor. Un duplicado, uno
  más viejo que llega tarde o uno de un servidor ya borrado no se emiten.
- **En el cliente:** igual tiene que ignorar un evento cuyo `updatedAt` no sea
  posterior al que ya tiene para ese servidor. Por ejemplo, si `GET /servers/me` ya
  trajo un estado más nuevo. Aplicarlo dos veces da el mismo resultado.
- **Entrega at-most-once:** no hay reintentos para sockets desconectados. Si el
  socket estaba caído, el cliente ve el cambio en el próximo `GET /servers/me`
  (al conectar o reconectar).

#### Uso en los clientes

Reemplazar `name`, `iconUrl` y `bannerUrl` del servidor en la lista (rail, encabezado,
banner) sin pedir `GET /servers/me`.
