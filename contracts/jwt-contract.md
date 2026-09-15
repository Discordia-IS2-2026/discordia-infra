# Contrato de JWT — Discordia

Mantenido por: A (emisor, en `discordia-users`) y B (consumidor, en
`discordia-gateway`). Cualquier cambio acá debe coordinarse entre ambos
antes de mergear, porque rompe a todos los consumidores del token.

## Forma del payload

```json
{
  "sub": "id-del-usuario",
  "rol": "user | staff",
  "type": "access | refresh",
  "iat": 1234567890,
  "exp": 1234571490
}
```

**Campo `type`:** distingue si el JWT es un
access token o un refresh token, aunque ambos estén firmados con el
mismo secreto. Sin este campo, un refresh token robado podría usarse
directamente como si fuera un access token contra cualquier endpoint
protegido durante toda su vida útil (días), en vez de estar limitado
únicamente a `POST /auth/refresh`.


**Regla de enforcement, implementada en `discordia-gateway`:**
`authenticate.ts` rechaza con `401` cualquier token cuyo `type` no sea
exactamente `"access"` — esto incluye tokens con `type: "refresh"` y
tokens sin el campo `type` en absoluto.

## Especificación

| Campo | Detalle |
|---|---|
| Algoritmo de firma | HS256 (simétrico) |
| Variable de entorno del secreto | `JWT_SECRET` (misma en `discordia-users` y `discordia-gateway`) |
| Nombres exactos de las claims | `sub` y `rol` |
| Duración del access token | `expires_in` viaja en la respuesta de login/registro/refresh (ej. `3600` segundos) — dato real |
| Endpoint de login | `POST /auth/login { email, password }` → `{ user, access_token, refresh_token, expires_in }` |
| Endpoint de refresh | `POST /auth/refresh { refresh_token }` → mismo shape que login. Pública, sin `Authorization` |
| Endpoint de logout | `POST /auth/logout` (requiere `Authorization`), invalida la sesión del lado del servidor |

## Quién lo consume

- `discordia-gateway/src/middleware/authenticate.ts`: valida la firma y
  expiración, lee `sub` y `rol`.
- `discordia-web/src/lib/authContext.tsx` y su equivalente en mobile y
  backoffice: decodifican (sin verificar firma) `sub` y `rol` para la UI.
