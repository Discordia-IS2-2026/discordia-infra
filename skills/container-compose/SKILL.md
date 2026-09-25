---
name: container-compose
description: >
  Usar al agregar un Dockerfile nuevo o al sumar un servicio al
  docker-compose.yml compartido de discordia-docs, para mantener el
  entorno local reproducible con un solo comando.
---

## Objetivo

Que `docker compose up` desde `discordia-docs` levante el entorno
completo del proyecto, sin pasos manuales adicionales, sin importar
cuántos servicios se hayan sumado.

## Workflow

1. Dockerfile multi-stage por servicio: una etapa de build (instala todo,
   compila) y una etapa final liviana (solo runtime + artefactos
   compilados). Ver `discordia-gateway/Dockerfile` (Node) y
   `discordia-media/Dockerfile` (Python) como referencia.
2. Checklist para sumar un servicio nuevo al compose:
   - Variables de entorno vía `environment:`, nunca hardcodeadas en el
     Dockerfile.
   - `healthcheck:` propio si el servicio tiene una dependencia crítica
     (DB, cache).
   - `depends_on` con `condition: service_healthy` hacia sus
     dependencias, no solo `service_started`.
   - Volumen persistente si la base de datos no debe perder datos entre
     reinicios.
3. Seeds re-ejecutables: si el servicio necesita datos base (ver skill
   `seeds`), that el script sea idempotente (correrlo dos veces no debe
   duplicar datos ni romper).

## Riesgos / edge cases

- Nunca copiar secretos reales dentro de la imagen Docker (ni en el
  Dockerfile ni en el contexto de build).
- Distinguir configuración de dev (en el compose) de la de producción
  (en el orquestador/PaaS elegido) — no deben mezclarse.
- Un solo `docker-compose.yml` canónico en `discordia-docs`; no crear
  copias parciales en otros repos que puedan desincronizarse.
