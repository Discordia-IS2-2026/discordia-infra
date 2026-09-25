---
name: observability
description: >
  Usar cuando se crea o modifica cualquier servicio backend de Discordia,
  para agregar /livez y /readyz con semántica diferenciada y logs
  estructurados con niveles configurables.
---

## Objetivo

Que todos los servicios (users, gateway, servers, messaging, media, etc.)
expongan el mismo contrato de salud y el mismo formato de log, sin importar
el lenguaje en el que estén escritos.

## Workflow

1. Implementar `GET /livez`: responde 200 si el proceso está vivo.
   NO debe consultar la base de datos ni ningún servicio externo.
2. Implementar `GET /readyz`: responde 200 solo si las dependencias
   críticas (DB, cache, storage) están alcanzables. Si alguna falla,
   responder 503 con la razón.
3. `/livez` y `/readyz` NUNCA comparten código de verificación.
4. Logs en JSON con los campos: `timestamp`, `level`
   (error|warn|info|debug), `service`, `trace_id`, `message`.
5. El `trace_id` se lee del header `x-trace-id` entrante y se propaga
   en cualquier llamada saliente (HTTP o evento de bus).

## Referencia de implementación

- Node/Express: ver `discordia-gateway/src/health.ts`.
- Python/FastAPI: ver `discordia-media/app/main.py` (endpoints `/livez` y `/readyz`).

## Riesgos / edge cases

- Un `/readyz` que responde 200 sin chequear la DB real es un bug, no un
  atajo válido.
- No loguear contraseñas, tokens ni datos personales, ni siquiera en nivel debug.
