# Contrato — check-membership v2 (interno: servers → voice / messaging)

**Endpoint:** `GET /internal/channels/{channelId}/membership?userId={uuid}`
**Dueños:** `server`. **Consumidores:** `messaging` y `voice`.
**Tipo de llamada:** síncrona, solo entre servicios (no expuesta por el gateway). `userId` es **el usuario consultado**, no quien llama.

## 1. Pregunta y respuesta
Voz pregunta: *«¿este usuario puede entrar a este canal, qué tipo de canal es y qué puede hacer en él?»* y servers responde con 4 datos.

## 2. Request
```http
GET /internal/channels/33333333-3333-4333-8333-333333333333/membership?userId=44444444-4444-4444-8444-444444444444
x-internal-token: <INTERNAL_SERVICE_TOKEN>      # solo si servers lo tiene definido (ver ##6)
x-trace-id: <opcional>
```
`channelId` y `userId` deben ser UUID; `userId` aparece exactamente una vez; no se aceptan otros parámetros.

## 3. Response `200 application/json` (siempre con `Cache-Control: private, no-store`)
| Campo | v1 | v2 | Significado |
|---|---|---|---|
| `allowed` | ✔ | ✔ | `true` si es dueño o miembro del servidor del canal (un baneado ya no es miembro → `false`). |
| `serverId` | | ✔ | Servidor al que pertenece el canal. **Servers lo devuelve siempre**, con `allowed` true o false. |
| `channelType` | | ✔ | `"TEXT"` o `"VOICE"`. Voz exige `VOICE`. Se devuelve siempre. |
| `permissions` | | ✔ | `string[]` con los permisos efectivos del usuario **en ese canal**. `[]` si `allowed` es `false`. |
| `blockedWords` | | ✔ (aditivo) | `string[]` con las palabras prohibidas del servidor del canal (filtro automático). `[]` si `allowed` es `false` o el servidor no tiene ninguna. Lo usa **messaging**; voice lo ignora. Ver ##8. |

Reglas de compatibilidad (los cambios son **aditivos**):
- Un consumidor **debe ignorar campos que no conoce** y **no debe depender** de `serverId`, `channelType`, `permissions` ni `blockedWords` cuando `allowed` es `false`.
- Un servers anterior al filtro de palabras no manda `blockedWords`; messaging lo trata como `[]` (no filtra nada).
- Un servers viejo (v1) responde solo `{ "allowed": true|false }`; voz lo acepta salvo que se exija v2 (##5).

### Ejemplos
Miembro, canal de voz (caso feliz):
```json
{ "allowed": true, "serverId": "11111111-1111-4111-8111-111111111111", "channelType": "VOICE",
  "permissions": ["VIEW_CHANNEL", "SEND_MESSAGES", "CONNECT_VOICE"] }
```
Miembro **sin** permiso de conectar (cuando existan roles): `allowed` es `true` pero la lista no trae `CONNECT_VOICE` → voz responde `403 missing_connect_permission`.
```json
{ "allowed": true, "serverId": "11111111-1111-4111-8111-111111111111", "channelType": "VOICE",
  "permissions": ["VIEW_CHANNEL", "SEND_MESSAGES"] }
```
No miembro, baneado o ya expulsado:
```json
{ "allowed": false, "serverId": "11111111-1111-4111-8111-111111111111", "channelType": "VOICE", "permissions": [] }
```
Canal de texto (voz responde `400 not_voice_channel`):
```json
{ "allowed": true, "serverId": "11111111-1111-4111-8111-111111111111", "channelType": "TEXT",
  "permissions": ["VIEW_CHANNEL", "SEND_MESSAGES", "CONNECT_VOICE"] }
```
Servers v1 (legado): `{ "allowed": true }`.

## 4. Permisos
| Permiso | Quién lo usa | Significado |
|---|---|---|
| `VIEW_CHANNEL` | todos | Puede ver el canal. |
| `SEND_MESSAGES` | messaging | Puede escribir en un canal de texto. |
| **`CONNECT_VOICE`** | **voice** | Puede **unirse** a un canal de voz. Para solo **ver** quién está conectado alcanza con `allowed: true`. |

**Estado actual (provisorio):** servers todavía no tiene roles; `effectivePermissions()` (`src/modules/channels/effective-permissions.ts`) devuelve los tres permisos a cualquier dueño/miembro y `[]` al resto.
**Pendiente:** reemplazar el cuerpo de esa función por los permisos reales (roles/overrides). El contrato no cambia.
Si se usa otro nombre para el permiso de conectar, voz lo ajusta con la variable `VOICE_CONNECT_PERMISSION` (sin tocar código).

## 5. Cómo decide voz (orden exacto, `VoiceService.authorize`)
1. Consulta este endpoint (timeout 2 s, 3 reintentos ante errores de red/5xx, circuit breaker).
2. `allowed == false` → **403 `forbidden`** («No tenés acceso a este canal de voz»).
3. `channelType` presente y distinto de `VOICE` → **400 `not_voice_channel`**.
4. `channelType` ausente (servers v1): se deja pasar con un *warning* en logs, **salvo** que `VOICE_REQUIRE_CONTRACT_V2=true`, en cuyo caso → **503**.
5. Para **unirse** (`join`): si `permissions` está presente y **no** incluye `CONNECT_VOICE` → **403 `missing_connect_permission`**. Si `permissions` está ausente (v1) alcanza con ser miembro.
6. Si pasa todo, emite el token del SFU.

`VOICE_REQUIRE_CONTRACT_V2` (variable de **voz**, default `false`): con `true`, voz **rechaza** respuestas v1 (sin `channelType`). Se activa cuando servers ya está en v2 en todos los entornos, para no «fallar abierto» por un servers viejo.

## 6. Autenticación entre servicios
Si servers tiene `INTERNAL_SERVICE_TOKEN`, exige `x-internal-token` igual en `/internal/*` (`401` si falta o no coincide). **Quien llama debe mandarlo:** voz (desde el commit «enviar x-internal-token a servers»), messaging (commit equivalente). Sin la variable, el comportamiento es el de siempre (red interna).

## 7. Errores
| HTTP | Significado | Qué hace voz |
|---|---|---|
| `400` | Identificadores inválidos | `400` |
| `401` | Falta/incorrecto `x-internal-token` | `503` (error de configuración entre servicios) |
| `404` | Canal o servidor inexistente | `404` |
| `5xx`, timeout | Servers no disponible | reintenta; si persiste `503` (**fail-closed**: nunca deja entrar) |

## 8. Palabras prohibidas (`blockedWords`)
El owner o un `ADMINISTRATOR` define la lista con `PUT /servers/{serverId}/word-filter` (contrato en `discordia-servers/docs/contracts/servers-api.md`). Servers la devuelve acá, tal como está guardada (minúsculas, una palabra por entrada, hasta 100), porque messaging ya consulta este endpoint en cada envío y edición: no hay otra llamada, ni caché, ni evento, y un cambio de la lista vale para el siguiente mensaje.

Messaging compara el `content` por **palabra completa**, sin distinguir mayúsculas ni tildes, y si hay coincidencia responde `422 blocked_words` sin persistir ni publicar nada (contrato en `discordia-messaging/docs/contracts/mensajeria.contract.md`).

```json
{ "allowed": true, "serverId": "11111111-1111-4111-8111-111111111111", "channelType": "TEXT",
  "permissions": ["VIEW_CHANNEL", "SEND_MESSAGES"], "blockedWords": ["spoiler", "troll"] }
```
