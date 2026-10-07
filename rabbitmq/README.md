# Suscripciones directas por servidor

Web y Mobile conectan a `ws://localhost:15674/ws` con Web STOMP. El broker crea
una cola exclusiva y temporal por pestaña/dispositivo, con un binding exacto
`server.<serverId>.order.updated` en `discordia.realtime`. Cada cliente recibe
su copia; clientes de otros servidores no reciben el evento.

Servers publica desde la outbox, sin consumir el evento ni reenviarlo por
Socket.IO. Los clientes obtienen su suscripción con
`GET /servers/:serverId/realtime` a través del gateway. RabbitMQ valida el JWT y
los permisos mediante los callbacks privados `servers:4022/rabbit/auth/*`.
Ese puerto no se publica y el front recibe únicamente permisos para su propia
cola y el servidor autorizado. Los clientes no pueden publicar eventos.

Antes de publicar, Servers cierra las conexiones del servidor que hayan perdido
membresía, vencido o sido revocadas en Redis. Así se invalidan también los permisos
que RabbitMQ conserva para conexiones ya abiertas. No hay consultas periódicas
para actualizar listas. Una conexión o reconexión recupera el estado por REST.

Configuración del front:

- Web: `VITE_RABBITMQ_WS_URL=ws://localhost:15674/ws`.
- Mobile: `EXPO_PUBLIC_RABBITMQ_WS_URL=ws://localhost:15674/ws`.
- Emulador: `adb reverse tcp:15674 tcp:15674`, además del puerto 3000 de REST.
- En un despliegue HTTPS, configurar un endpoint `wss://` con TLS.

Para actualizar el broker existente conservando su nombre de nodo y sus datos,
definir `RABBITMQ_NODE_HOSTNAME` en `.env` con el resultado de:

```bash
docker inspect discordia-infra-rabbitmq-1 --format '{{.Config.Hostname}}'
```

En instalaciones nuevas se usa el nombre estable `rabbitmq`.

```bash
docker compose up -d --build rabbitmq servers gateway
```

No usar `down -v` ni renovar los volúmenes para actualizar la imagen del broker.
