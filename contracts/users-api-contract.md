# Discordia Users

Servicio encargado de la autenticacion y gestion de usuarios.

Actualmente incluye:

- Registro de usuarios
- Inicio de sesion
- Renovacion de sesion
- Cierre de sesion
- Recuperacion de contraseña

## API

### POST `/auth/register`

Registra un nuevo usuario.

#### Recibe

    {
      "name": "Ana Perez",
      "email": "ana@example.com",
      "password": "Passw0rd"
    }

La contraseña debe tener:

- Al menos 8 caracteres
- Una mayuscula
- Una minuscula
- Un numero

#### Devuelve - 201

Si el registro es exitoso, se crea la cuenta y se devuelve una sesion.

    {
      "user": {
        "id": "uuid",
        "name": "Ana Perez",
        "email": "ana@example.com",
        "created_at": "2026-09-13T20:00:00Z"
      },
      "access_token": "jwt...",
      "refresh_token": "refresh...",
      "expires_in": 3600
    }

#### Errores

- `400` : Email invalido o contraseña insegura.
- `409` : El email ya esta registrado.

---

### POST `/auth/login`

Inicia sesion con email y contraseña.

#### Recibe

    {
      "email": "ana@example.com",
      "password": "Passw0rd"
    }

#### Devuelve - 200

    {
      "user": {
        "id": "uuid",
        "name": "Ana Perez",
        "email": "ana@example.com",
        "created_at": "2026-09-13T20:00:00Z"
      },
      "access_token": "jwt...",
      "refresh_token": "refresh...",
      "expires_in": 3600
    }

#### Devuelve - 200 (cuenta con verificacion en dos pasos activa)

Si el usuario tiene el 2FA activo, el login **no** devuelve la sesion: devuelve un
`mfa_token` para completar el segundo paso con `POST /auth/login/2fa`. Sin 2FA (o con
una activacion pendiente sin confirmar) la respuesta es la de arriba, igual que antes.

    {
      "mfa_required": true,
      "mfa_token": "jwt...",
      "expires_in": 300
    }

El cliente distingue los dos casos por la presencia de `mfa_required`.

#### Errores

- `401` : Credenciales invalidas.
- `403` : Cuenta suspendida.

Se devuelve el mismo error tanto si el email no existe como si la contraseña es incorrecta.

---

### POST `/auth/login/2fa`

Segundo paso del login con 2FA. Es **publica**: no lleva `Authorization` (el
`mfa_token` viaja en el body).

Sirve igual para el `mfa_token` de `POST /auth/login`, `POST /auth/google` y
`POST /auth/google/complete`.

#### Recibe

    {
      "mfa_token": "jwt...",
      "code": "123456"
    }

`code` es el codigo de 6 digitos de la app autenticadora o un codigo de recuperacion
(`XXXX-XXXX-XXXX-XXXX`; tambien sin guiones y en minusculas).

#### Devuelve - 200

La sesion, como el login, mas si se uso un codigo de recuperacion:

    {
      "user": { "id": "uuid", "name": "Ana Perez", "email": "ana@example.com", "role": "user", "created_at": "2026-09-13T20:00:00Z" },
      "access_token": "jwt...",
      "refresh_token": "refresh...",
      "expires_in": 3600,
      "recovery_code_used": true,
      "recovery_codes_remaining": 9
    }

`recovery_code_used` siempre viene. `recovery_codes_remaining` es `null` con un codigo
TOTP; con un codigo de recuperacion indica cuantos quedan (el cliente recomienda
regenerarlos).

#### Errores

- `400` `invalid-mfa-code` : Codigo incorrecto, vencido o ya usado. Sin sesion.
- `401` `mfa-token-invalid` : `mfa_token` invalido, vencido (5 minutos), ya usado, bloqueado tras 5 codigos incorrectos, o la cuenta ya no tiene 2FA. Hay que volver a iniciar sesion.
- `403` `account-suspended` : Cuenta suspendida.
- `429` `too-many-attempts` : Demasiados codigos incorrectos para la cuenta (10 cada 15 minutos). Trae `Retry-After`.
- `503` `temporarily-unavailable` : No se pudo verificar el limite de intentos (falla cerrado).

El gateway ademas limita esta ruta a 10 intentos cada 5 minutos por IP (`429`).

---

### POST `/auth/google`

Login con Google. Es **publica**. Recibe el ID token de Google y `status` indica el
resultado.

#### Recibe

    {
      "id_token": "jwt-de-google..."
    }

#### Devuelve - 200 (`authenticated`)

La cuenta ya existia y no tiene 2FA activo. Si encontro una cuenta con ese email, la
identidad de Google queda vinculada.

    {
      "status": "authenticated",
      "session": {
        "user": { "id": "uuid", "name": "Ana Perez", "email": "ana@example.com", "role": "user", "created_at": "2026-09-13T20:00:00Z" },
        "access_token": "jwt...",
        "refresh_token": "refresh...",
        "expires_in": 3600
      }
    }

#### Devuelve - 200 (`username_required`)

Primer ingreso: falta elegir el nombre con `POST /auth/google/complete`.

    {
      "status": "username_required",
      "signup_token": "jwt...",
      "email": "ana@example.com",
      "suggested_name": "Ana",
      "avatar_url": "https://lh3.googleusercontent.com/a/foto"
    }

`avatar_url` puede ser `null`.

#### Devuelve - 200 (`mfa_required`)

La cuenta tiene 2FA activo: **no** hay sesion. Los campos son los de `POST /auth/login`
mas `status`, y el segundo paso es el mismo: `POST /auth/login/2fa`. Si encontro una
cuenta con ese email, la identidad de Google queda vinculada aunque el segundo paso
no se complete.

    {
      "status": "mfa_required",
      "mfa_required": true,
      "mfa_token": "jwt...",
      "expires_in": 300
    }

#### Errores

- `401` `invalid-google-token` : ID token invalido, vencido o con el email sin verificar.
- `403` `account-suspended` : Cuenta suspendida.
- `503` `identity-provider-unavailable` : No se pudo contactar a Google.

---

### POST `/auth/google/username-check`

Indica si un nombre esta libre. Es **publica**, pero exige el `signup_token`.

#### Recibe

    {
      "signup_token": "jwt...",
      "name": "ana_dev"
    }

#### Devuelve - 200

    {
      "name": "ana_dev",
      "available": true
    }

#### Errores

- `401` : Signup token invalido o vencido.

---

### POST `/auth/google/complete`

Termina el primer ingreso con Google: crea la cuenta (sin contraseña y sin 2FA) con el
nombre elegido. Es **publica**.

Si la identidad o el email ya tienen cuenta (doble envio, carrera, o se registro con
contraseña mientras tanto), entra a esa cuenta y vincula la identidad si hace falta.

#### Recibe

    {
      "signup_token": "jwt...",
      "name": "ana_dev"
    }

#### Devuelve - 201

La sesion, con el mismo formato que `POST /auth/login`.

#### Devuelve - 201 (la cuenta existente tiene 2FA activo)

**No** hay sesion: se completa con `POST /auth/login/2fa`.

    {
      "mfa_required": true,
      "mfa_token": "jwt...",
      "expires_in": 300
    }

Como en `/auth/login`, el cliente distingue los dos casos por la presencia de
`mfa_required`.

#### Errores

- `401` : Signup token invalido o vencido.
- `403` `account-suspended` : Cuenta suspendida.
- `409` : El nombre de usuario ya esta en uso.

---

### POST `/auth/refresh`

Renueva la sesion utilizando un refresh token.

#### Recibe

    {
      "refresh_token": "refresh..."
    }

#### Devuelve - 200

Una nueva sesion con los tokens correspondientes.

#### Errores

- `401` : Refresh token invalido o expirado.

---

### POST `/auth/logout`

Cierra la sesion del usuario.

Este endpoint requiere autenticacion mediante JWT.

#### Header

    Authorization: Bearer <access_token>

#### Recibe

El body es opcional. Puede recibir el refresh token para invalidarlo tambien.

    {
      "refresh_token": "refresh..."
    }

#### Devuelve - 204

La sesion fue cerrada correctamente.

#### Errores

- `401` : Token invalido o usuario no autenticado.

---

### POST `/auth/password/forgot`

Solicita la recuperacion de contraseña.

#### Recibe

    {
      "email": "ana@example.com"
    }

#### Devuelve - 202

Se devuelve el mismo mensaje independientemente de si el email esta registrado o no.

    {
      "message": "Si el correo esta registrado, vas a recibir un email con instrucciones para recuperar tu contraseña."
    }

El enlace de recuperacion es:

- De un solo uso.
- Valido por un maximo de 1 hora.

#### Errores

- `429` : Se supero el limite de solicitudes de recuperacion.

---

### POST `/auth/password/reset`

Permite establecer una nueva contraseña utilizando el token recibido por email.

#### Recibe

    {
      "token": "token-de-recuperacion",
      "new_password": "NewPassw0rd",
      "new_password_confirmation": "NewPassw0rd"
    }

La nueva contraseña debe cumplir los mismos requisitos que durante el registro.

#### Devuelve - 200

    {
      "message": "Tu contraseña fue actualizada correctamente."
    }

El token utilizado queda invalidado.

#### Errores

- `400` : La contraseña no cumple los requisitos o no coincide con la confirmacion.
- `410` : El token expiro o ya fue utilizado.

---

## Verificacion en dos pasos (2FA)

TOTP (Google Authenticator, Authy, etc.) con 10 codigos de recuperacion de un solo
uso. Todos estos endpoints requieren autenticacion mediante JWT:

    Authorization: Bearer <access_token>

Las acciones que vuelven a pedir la contraseña responden `403` (nunca `401`) si es
incorrecta, para que el cliente no lo confunda con una sesion vencida. Los fallos
(contraseña o codigo incorrectos) de estos cuatro endpoints comparten un limite por
cuenta: 10 cada 15 minutos (`429` `too-many-attempts` con `Retry-After`).

Las cuentas solo de Google (creadas con Google, sin contraseña) **no** usan el 2FA de
Discordia: delegan el segundo factor en Google. Los clientes no les ofrecen estas
acciones (ver `has_password` abajo). Si igual se llama a `setup`, `recovery-codes` o
`disable`, la respuesta es `409` `federated-account`, que no cuenta como intento fallido.
Las cuentas con contraseña que además entran con Google usan el 2FA de Discordia como
siempre.

    {
      "type": "https://api.discordia.com/problems/federated-account",
      "title": "Federated account",
      "status": 409,
      "detail": "Tu cuenta usa Google para iniciar sesión. Para protegerla con verificación en dos pasos, activala en tu cuenta de Google.",
      "instance": "https://.../auth/2fa/setup"
    }

`detail` en `setup` es el de arriba. En `recovery-codes` y `disable`: "Tu cuenta usa
Google para iniciar sesión y no tiene verificación en dos pasos de Discordia. Para
protegerla, activala en tu cuenta de Google."

### Perfil propio: `GET /users/me`

Ademas de los datos del perfil, trae dos campos que **solo** aparecen en el perfil
propio (`GET /users/me` y `PUT /users/me`), nunca en `GET /users/{id}` ni en
`GET /users?ids=`:

    {
      "...": "id, name, email, role, created_at, bio, avatar_url, custom_status, custom_status_emoji",
      "two_factor_enabled": false,
      "has_password": true
    }

- `two_factor_enabled`: si la verificacion en dos pasos esta activa.
- `has_password`: si la cuenta tiene contraseña de Discordia. `false` en las cuentas
  solo de Google: el cliente no les muestra el 2FA de Discordia. Pasa a `true` si la
  definen con "Olvidé mi contraseña". No se expone nada mas de la contraseña.


### POST `/auth/2fa/setup`

Empieza la activacion: genera un secreto nuevo, pendiente durante 10 minutos (un
setup anterior sin confirmar se reemplaza).

#### Recibe

    {
      "password": "Passw0rd"
    }

#### Devuelve - 200

    {
      "otpauth_uri": "otpauth://totp/Discordia:ana%40example.com?secret=JBSWY3DPEHPK3PXP...&issuer=Discordia",
      "secret": "JBSWY3DPEHPK3PXP..."
    }

El cliente muestra `otpauth_uri` como codigo QR. `secret` es la misma clave en texto,
para cargarla a mano.

#### Errores

- `401` : Token invalido o usuario no autenticado.
- `403` `invalid-password` : Contraseña incorrecta.
- `409` `mfa-already-enabled` : El 2FA ya esta activo.
- `409` `federated-account` : La cuenta es solo de Google (no usa el 2FA de Discordia).
- `429` `too-many-attempts` / `503` `temporarily-unavailable`.

### POST `/auth/2fa/confirm`

Confirma la activacion con un codigo de la app autenticadora.

#### Recibe

    {
      "code": "123456"
    }

#### Devuelve - 200

    {
      "recovery_codes": ["ABCD-EFGH-JKMN-PQRS", "..."]
    }

Los 10 codigos de recuperacion se devuelven **una sola vez**.

#### Errores

- `400` `invalid-mfa-code` : Codigo incorrecto.
- `401` : Token invalido o usuario no autenticado.
- `409` `mfa-setup-not-pending` : No hay una activacion en curso o vencio (volver a empezar con setup).
- `409` `mfa-already-enabled` : El 2FA ya esta activo.
- `429` `too-many-attempts` / `503` `temporarily-unavailable`.

### POST `/auth/2fa/recovery-codes`

Regenera los codigos de recuperacion: los anteriores (usados o no) dejan de servir.

#### Recibe

    {
      "password": "Passw0rd"
    }

#### Devuelve - 200

    {
      "recovery_codes": ["ABCD-EFGH-JKMN-PQRS", "..."]
    }

Se devuelven **una sola vez**.

#### Errores

- `401` : Token invalido o usuario no autenticado.
- `403` `invalid-password` : Contraseña incorrecta.
- `409` `mfa-not-enabled` : El 2FA no esta activo.
- `409` `federated-account` : La cuenta es solo de Google (no usa el 2FA de Discordia).
- `429` `too-many-attempts` / `503` `temporarily-unavailable`.

### POST `/auth/2fa/disable`

Desactiva el 2FA (o cancela una activacion pendiente). El proximo login ya no pide
codigo. No cierra otras sesiones.

#### Recibe

    {
      "password": "Passw0rd"
    }

#### Devuelve - 204

El 2FA fue desactivado.

#### Errores

- `401` : Token invalido o usuario no autenticado.
- `403` `invalid-password` : Contraseña incorrecta.
- `409` `mfa-not-enabled` : No hay 2FA activo ni pendiente.
- `409` `federated-account` : La cuenta es solo de Google (no usa el 2FA de Discordia).
- `429` `too-many-attempts` / `503` `temporarily-unavailable`.

---

## Autenticacion

Los endpoints que requieren autenticacion utilizan JWT.

El token se envia mediante el header:

    Authorization: Bearer <access_token>

El JWT contiene informacion para identificar al usuario y su rol.

Los access tokens tienen una duracion limitada. Para renovar la sesion se utiliza el refresh token.

---

## Contraseñas

Las contraseñas deben cumplir:

- Minimo 8 caracteres.
- Al menos una mayuscula.
- Al menos una minuscula.
- Al menos un numero.

Las contraseñas se almacenan de forma segura utilizando BCrypt.

---

## Manejo de errores

Los errores de la API utilizan el formato `application/problem+json`.

Ejemplo:

    {
      "type": "https://api.miapp.com/errors/invalid-credentials",
      "title": "Credenciales invalidas",
      "status": 401,
      "detail": "Correo electronico o contraseña incorrectos."
    }

