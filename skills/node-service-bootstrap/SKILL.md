---
name: node-service-bootstrap
description: >
  Usar al crear un servicio nuevo en TypeScript/Node (aplica a gateway,
  servers y messaging), para que los tres partan de la misma estructura.
---

## Objetivo

Que cualquier integrante que abra cualquiera de los tres repos Node
encuentre la misma organización de carpetas, el mismo estilo de
configuración, y los mismos health checks desde el primer commit.

## Workflow

1. Estructura de carpetas: `src/config.ts`, `src/middleware/`,
   `src/routes/`, `src/health.ts`, `src/index.ts` — ver
   `discordia-gateway` como referencia completa.
2. `tsconfig.json` común (target ES2022, módulo CommonJS, `strict: true`).
3. Scripts estándar en `package.json`: `dev`, `build`, `start`, `lint`,
   `test`, `test:coverage`.
4. Logger estructurado + `/livez` y `/readyz` desde el primer commit del
   servicio (ver skill `observability`), no agregados después.
5. Todas las variables de configuración vía `process.env`, centralizadas
   en un único `config.ts` que falla rápido (lanza excepción al
   arrancar) si falta algo crítico.
6. Dockerfile multi-stage (build → runtime liviano).

## Riesgos / edge cases

- No copiar y pegar el scaffold sin entenderlo — cada servicio adapta
  las rutas y middlewares a su propio dominio, pero mantiene la misma
  forma.
- Si un servicio necesita desviarse de esta estructura, documentarlo en
  un ADR explicando por qué.
