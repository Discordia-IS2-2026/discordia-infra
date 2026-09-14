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

#### Errores

- `401` : Credenciales invalidas.

Se devuelve el mismo error tanto si el email no existe como si la contraseña es incorrecta.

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

