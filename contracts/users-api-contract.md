# Contrato de API — discordia-users

Consumido por: los tres clientes (`discordia-web`, `discordia-mobile`, `discordia-backoffice`),

## `POST /auth/register`

**Request**
```json
{ "email": "lucia@test.com", "password": "Passw0rd1" }
```

**Response 201**
```json
{ "accessToken": "eyJ...", "refreshToken": "8f3a..." }
```
Supuesto: el registro deja al usuario logueado de una (consistente con
la US 1, CA 1: *"se crea la cuenta y el usuario accede a la
plataforma"*), en vez de exigir un login aparte después.

**Errores esperados**
- `409` — email ya registrado
- `422` — email con formato inválido, o contraseña que no cumple la
  política (8+ caracteres, mayúscula, minúscula, número)

---

## `POST /auth/login`

**Request**
```json
{ "email": "lucia@test.com", "password": "Passw0rd1" }
```

**Response 200**
```json
{ "accessToken": "eyJ...", "refreshToken": "8f3a..." }
```

**Errores esperados**
- `401` — email o contraseña incorrectos. **Mismo mensaje genérico** en
  ambos casos (anti-enumeración), sin indicar cuál de los dos campos
  falló.

---

## `POST /auth/refresh`

**Request**
```json
{ "refreshToken": "8f3a..." }
```

**Response 200**
```json
{ "accessToken": "eyJ...", "refreshToken": "8f3a..." }
```

**Errores esperados**
- `401` — refresh token inválido o expirado (el cliente debe mandar al
  usuario a `/login` en este caso)

---

## `POST /auth/recover`

**Request**
```json
{ "email": "lucia@test.com" }
```

**Response 200** — **siempre el mismo mensaje**, exista o no el email:
```json
{ "message": "Si el email existe, vas a recibir un enlace de recupero" }
```

---

## `POST /auth/recover/confirm`

**Request**
```json
{ "token": "token-recibido-por-email", "newPassword": "NuevaPass1" }
```

**Response 200**
```json
{ "message": "Contraseña actualizada" }
```

**Errores esperados**
- `400` — token inválido, ya usado, o expirado (máx. 1 hora de vida)
- `422` — la nueva contraseña no cumple la política

---

## `GET /users/me`

Requiere `Authorization: Bearer <accessToken>`.

**Response 200**
```json
{
  "id": "user-123",
  "displayName": "Lucía",
  "bio": "Master de una mesa de rol los viernes",
  "avatarUrl": "http://localhost:9000/discordia-media/avatar/abc.png"
}
```

Nota: **no debe incluir** `email` ni ningún dato privado en este
endpoint según el RNF de minimización de datos en APIs — si el email
hace falta en algún lado del frontend, debe ser un campo explícito y
justificado, no "porque ya está en el objeto".

---

## `PUT /users/me`

Requiere `Authorization: Bearer <accessToken>`.

**Request**
```json
{
  "displayName": "Lucía G.",
  "bio": "Master de una mesa de rol los viernes",
  "avatarUrl": "http://localhost:9000/discordia-media/avatar/abc.png"
}
```

**Response 200** — mismo shape que `GET /users/me`, ya actualizado.

**Errores esperados**
- `422` — `displayName` vacío o `bio` supera el largo máximo

---

## Formato de error asumido

```json
{ "detail": "mensaje de error legible" }
```

