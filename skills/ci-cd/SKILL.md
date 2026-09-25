---
name: ci-cd
description: >
  Usar al crear o modificar el pipeline de un repo de Discordia (lint,
  tests, cobertura, build, deploy). Aplica a todos los repos backend y
  frontend.
---

## Objetivo

Que ningún PR se pueda mergear si rompe lint, tests, o baja la cobertura
del 70%, y que el deploy a producción sea automático desde `main`.

## Workflow

1. Un workflow de GitHub Actions por repo, disparado en `pull_request` y
   `push` a `main`, filtrado por `paths` si el repo es parte de un
   monorepo.
2. Jobs en este orden: instalar dependencias (con cache) → lint → tests
   con reporte de cobertura → gate explícito de cobertura ≥70% → build.
3. Activar "branch protection" en la configuración del repo de GitHub
   para que el job de CI sea un check obligatorio antes de poder
   mergear (esto es un ajuste de UI de GitHub, no un archivo de código).
4. CD: un job separado, disparado solo en push a `main` (o en tags), que
   construye la imagen Docker y la despliega al proveedor elegido.
5. Ver implementaciones de referencia en `discordia-gateway/.github` (Node)
   y `discordia-media/.github` (Python) — mismo esqueleto, distinto
   runtime.

## Riesgos / edge cases

- Nunca commitear secretos: usar `secrets.` de GitHub Actions, nunca
  hardcodear tokens o claves en el workflow.
- Si el gate de cobertura no está implementado (solo se reporta pero no
  falla el job), no cuenta como cumplido.
- Cachear dependencias por lockfile, no por versión de Node/Python, para
  invalidar el cache cuando corresponde.
