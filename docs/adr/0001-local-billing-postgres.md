# Billing local: PostgreSQL compartido y credenciales separadas

Estado: aceptado para integración local; extendido a la configuración productiva.

Infra usa una instancia PostgreSQL 16 con bases independientes para Users, Servers
y Notifications. Billing seguirá ese patrón, con la base `discordia_billing` y el
rol `billing`, sin SUPERUSER, CREATEDB, CREATEROLE, REPLICATION ni BYPASSRLS.

Una tarea administrativa `billing-db` espera PostgreSQL saludable y ejecuta
`scripts/provision-billing-db.sh`. No depende de initdb: funciona también cuando el
volumen ya tiene datos. Usa un advisory lock para serializar el aprovisionamiento,
escapa nombres y contraseñas con PostgreSQL y rechaza roles privilegiados o bases
que tengan otro propietario. No cambia contraseñas existentes. Se revocan permisos
PUBLIC sobre la base/schema; Billing obtiene los necesarios para sus migraciones.

`billing-migrate` recibe solamente las credenciales de Billing, ejecuta las cinco
migraciones existentes y el seed idempotente. El runtime espera el éxito de esa
tarea y recibe las mismas credenciales limitadas, nunca las administrativas.
El volumen `pg_data` y la red default existentes se reutilizan. No hay un nuevo
contenedor PostgreSQL ni una transacción distribuida.

El Compose independiente de Billing y su volumen permanecen intactos. La base de
Infra empieza vacía: no se importan contratos, pagos ni períodos. No ejecutar ambos
runtimes con la misma cuenta MP como si fueran una única fuente de verdad. La
migración de datos, si se desea más adelante, requiere una tarea explícita con
backup y verificación. No se cambia el `.env` existente de Billing automáticamente.

Deuda conocida: los demás servicios locales siguen usando el usuario inicial
`discordia`, con privilegios administrativos. Esa cuenta puede entrar en Billing
pese a REVOKE PUBLIC; no hay aislamiento estricto ante servicios comprometidos.
Separar esas credenciales queda pendiente, sin cambiar sus bases en esta entrega.

La API 4060 no se publica al host: se consume mediante Gateway con JWT e identidad
inyectada. El callback 4061 se publica solo en loopback para un túnel de desarrollo,
con autenticación propia. Gateway rechaza `/billing/webhooks` incluso con JWT.
En producción no se publica ninguno de los dos puertos: Caddy enruta solamente
la ruta exacta del webhook a 4061, manteniendo HMAC obligatorio, y Gateway sirve
la API privada. Se reutilizan el mismo script idempotente y la instancia/volumen
existentes. El manifiesto rastrea los SHAs del runtime y el job de migración;
deploy.sh valida y recarga Caddy para activar rutas de un archivo ya montado.
No se añade una dependencia RabbitMQ sin publisher activo. La deuda de permisos
administrativos de los servicios anteriores también aplica en producción.

Esta extensión no despliega ni migra datos existentes automáticamente. Operación,
activación y rollback en [Billing en producción](../billing-production.md).
