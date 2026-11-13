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
exactamente `"access"` — esto incluye tokens con `type: "refresh"`,
`type: "mfa"` y tokens sin el campo `type` en absoluto.

**`type: "mfa"` (verificación en dos pasos):** con 2FA activo, `POST /auth/login`,
`POST /auth/google` y `POST /auth/google/complete` devuelven un `mfa_token` en lugar
de la sesión. Es un JWT firmado igual, sin `rol`,
de 5 minutos y un solo uso (tiene `jti`):

```json
{ "sub": "id-del-usuario", "type": "mfa", "iat": 1234567890, "exp": 1234568190, "jti": "uuid" }
```

Solo sirve en el body de `POST /auth/login/2fa` (ruta pública, que lo valida
`discordia-users`). Ningún endpoint protegido lo acepta como sesión, por la regla de
arriba (gateway, sockets y servicios exigen `type: "access"`).

## Especificación

| Campo | Detalle |
|---|---|
| Algoritmo de firma | HS256 (simétrico) |
| Variable de entorno del secreto | `JWT_SECRET` (misma en `discordia-users` y `discordia-gateway`) |
| Nombres exactos de las claims | `sub` y `rol` |
| Duración del access token | `expires_in` viaja en la respuesta de login/registro/refresh (ej. `3600` segundos) — dato real |
| Endpoint de login | `POST /auth/login { email, password }` → `{ user, access_token, refresh_token, expires_in }`, o con 2FA activo `{ mfa_required: true, mfa_token, expires_in }` |
| Login con Google | `POST /auth/google { id_token }` → `{ status, ... }` con `status` `authenticated`, `username_required` o `mfa_required`. Ver `users-api-contract.md` |
| Segundo paso con 2FA | `POST /auth/login/2fa { mfa_token, code }` → la sesión (mismo shape que login, más `recovery_code_used` y `recovery_codes_remaining`). Pública, sin `Authorization` |
| Endpoint de refresh | `POST /auth/refresh { refresh_token }` → mismo shape que login. Pública, sin `Authorization` |
| Endpoint de logout | `POST /auth/logout` (requiere `Authorization`), invalida la sesión del lado del servidor |

## Quién lo consume

- `discordia-gateway/src/middleware/authenticate.ts`: valida la firma y
  expiración, lee `sub` y `rol`.
- `discordia-web/src/lib/authContext.tsx` y su equivalente en mobile y
  backoffice: decodifican (sin verificar firma) `sub` y `rol` para la UI.
