# Contrato de JWT — Discordia

Mantenido por: A (emisor, en `discordia-users`) y B (consumidor, en
`discordia-gateway`). Cualquier cambio acá debe coordinarse entre ambos
antes de mergear, porque rompe a todos los consumidores del token.

## Forma del payload

```json
{
  "sub": "id-del-usuario",
  "rol": "user | staff",
  "iat": 1234567890, 
  "exp": 1234571490
}
```

## Especificación

| Campo | Detalle |
|---|---|
| Algoritmo de firma | HS256 (simétrico) |
| Variable de entorno del secreto | `JWT_SECRET` (misma en `discordia-users` y `discordia-gateway`) |
| Duración del access token | A definir — valor propuesto: 15 min |
| Duración del refresh token | A definir — valor propuesto: 7 días |
| Endpoint de refresh | `POST /auth/refresh { refreshToken }` → `{ accessToken, refreshToken }` |
| Endpoint de login | `POST /auth/login { email, password }` → `{ accessToken, refreshToken }` |

## Quién lo consume

- `discordia-gateway/src/middleware/authenticate.ts`: valida la firma y
  expiración, lee `sub` y `rol`.
- `discordia-web/src/lib/authContext.tsx` y su equivalente en mobile y
  backoffice: decodifican (sin verificar firma) `sub` y `rol` para la UI.
