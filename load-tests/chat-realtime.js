// Prueba de carga de mensajería en tiempo real (k6).
//
// Simula un canal de texto con muchos usuarios conectados a la vez:
//   - listeners: USERS usuarios con un Socket.IO abierto contra el canal (por el
//     gateway, igual que web y mobile). Miden cuánto tarda en llegarles cada
//     mensaje desde que se envió (ws_delivery_latency).
//   - senders:   envían mensajes por HTTP (POST /channels/:id/messages) con una
//     tasa que sube hasta SEND_RATE mensajes por segundo y se sostiene.
//   - history:   leen el historial del canal (GET /channels/:id/messages) a
//     HISTORY_RATE pedidos por segundo, como quien abre el canal.
//
// Todo pasa por el gateway: validación de JWT, proxy, servers (membresía),
// Cassandra, RabbitMQ (fanout) y Socket.IO.
//
// En setup() registra usuarios nuevos (emails @discordia.app con un id de corrida),
// crea un servidor y los une con una invitación. No usa /auth/login, que tiene
// rate limit de 10 intentos cada 5 minutos por IP.
//
// Uso: scripts/load-test.sh (variables en el encabezado del script).

import http from 'k6/http';
import ws from 'k6/ws';
import { check, fail } from 'k6';
import encoding from 'k6/encoding';
import { Counter, Rate, Trend } from 'k6/metrics';

const API = (__ENV.API_URL || 'http://localhost:3000').replace(/\/+$/, '');
// CHAT_URL: base para enviar, leer historial y abrir el socket. Por defecto el
// gateway; apuntarlo a messaging (http://localhost:4030) saca al gateway del
// camino y sirve para aislar cuellos de botella (manda el x-user-id que pondría el
// gateway, sacado del JWT). El setup siempre usa API_URL.
const CHAT_URL = (__ENV.CHAT_URL || API).replace(/\/+$/, '');
const WS_URL = CHAT_URL.replace(/^http/, 'ws');
const USERS = Number(__ENV.USERS || 50);
const SEND_RATE = Number(__ENV.SEND_RATE || 10);
const HISTORY_RATE = Number(__ENV.HISTORY_RATE || 20);
const HOLD_SECONDS = Number(__ENV.HOLD_SECONDS || 120);
const RAMP_SECONDS = 30;
const WARMUP_SECONDS = 10;
const PASSWORD = 'CargaK6-2026';
const RUN_ID = __ENV.RUN_ID || `${Date.now().toString(36)}`;

const LISTEN_SECONDS = WARMUP_SECONDS + RAMP_SECONDS + HOLD_SECONDS + 20;
const MARK = 'k6:';

const deliveryLatency = new Trend('ws_delivery_latency', true);
const wsReceived = new Counter('ws_messages_received');
const wsConnectOk = new Rate('ws_connect_ok');
const messagesSent = new Counter('messages_sent');

export const options = {
  setupTimeout: '10m',
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  scenarios: {
    listeners: {
      executor: 'per-vu-iterations',
      exec: 'listen',
      vus: USERS,
      iterations: 1,
      maxDuration: `${LISTEN_SECONDS + 30}s`,
    },
    senders: {
      executor: 'ramping-arrival-rate',
      exec: 'send',
      startTime: `${WARMUP_SECONDS}s`,
      startRate: 1,
      timeUnit: '1s',
      preAllocatedVUs: Math.max(10, SEND_RATE * 2),
      maxVUs: Math.max(50, SEND_RATE * 10),
      stages: [
        { target: SEND_RATE, duration: `${RAMP_SECONDS}s` },
        { target: SEND_RATE, duration: `${HOLD_SECONDS}s` },
      ],
    },
    history: {
      executor: 'constant-arrival-rate',
      exec: 'history',
      startTime: `${WARMUP_SECONDS}s`,
      rate: HISTORY_RATE,
      timeUnit: '1s',
      duration: `${RAMP_SECONDS + HOLD_SECONDS}s`,
      preAllocatedVUs: Math.max(10, HISTORY_RATE),
      maxVUs: Math.max(50, HISTORY_RATE * 5),
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:send_message}': ['p(95)<500'],
    'http_req_duration{name:history}': ['p(95)<500'],
    ws_delivery_latency: ['p(95)<1000'],
    ws_connect_ok: ['rate>0.99'],
  },
};

function request(method, path, token, body, name, base = API) {
  const params = {
    headers: { 'content-type': 'application/json' },
    tags: { name: name || path },
  };
  if (token) params.headers.authorization = `Bearer ${token}`;
  if (token && base !== API) params.headers['x-user-id'] = userIdOf(token);
  return http.request(method, `${base}${path}`, body === undefined ? null : JSON.stringify(body), params);
}

function userIdOf(token) {
  return JSON.parse(encoding.b64decode(token.split('.')[1], 'rawurl', 's')).sub;
}

function mustOk(res, what) {
  if (res.status < 200 || res.status >= 300) {
    fail(`${what}: ${res.status} ${String(res.body).slice(0, 300)}`);
  }
  return res.json();
}

function register(i) {
  const name = `k6-${RUN_ID}-${i}`;
  const res = request('POST', '/auth/register', null, {
    name,
    email: `${name}@discordia.app`,
    password: PASSWORD,
  }, 'setup_register');
  const body = mustOk(res, `registro de ${name}`);
  const token = body.access_token;
  if (!token) fail(`registro de ${name} sin access_token: ${JSON.stringify(Object.keys(body))}`);
  return token;
}

export function setup() {
  const health = http.get(`${API}/readyz`, { tags: { name: 'setup_readyz' } });
  if (health.status !== 200) fail(`el gateway no está ready en ${API}/readyz (${health.status})`);

  const tokens = [];
  for (let i = 0; i < USERS; i++) tokens.push(register(i));
  const owner = tokens[0];

  const server = mustOk(request('POST', '/servers', owner, { name: `Carga ${RUN_ID}` }, 'setup_server'), 'crear servidor');
  const channels = mustOk(request('GET', `/servers/${server.id}/channels`, owner, undefined, 'setup_channels'), 'listar canales');
  const channel = channels.find((c) => c.type === 'TEXT');
  if (!channel) fail('el servidor no tiene canal de texto');

  const invite = mustOk(request('POST', `/servers/${server.id}/invites`, owner, {}, 'setup_invite'), 'crear invitación');
  for (let i = 1; i < tokens.length; i++) {
    mustOk(request('POST', `/invites/${invite.code}/join`, tokens[i], undefined, 'setup_join'), `unirse (${i})`);
  }

  console.log(`setup: ${USERS} usuarios, servidor ${server.id}, canal ${channel.id}`);
  return { tokens, channelId: channel.id };
}

// Socket.IO v4 sobre WebSocket, a mano: k6 no trae cliente de Socket.IO.
//   "0{...}"  open de engine.io -> respondemos "40{auth}" (connect al namespace /)
//   "40{...}" connect ok; "44{...}" connect rechazado
//   "2"       ping del servidor -> "3" (pong)
//   "42[...]" evento: ["message.created", payload]
export function listen(data) {
  const token = data.tokens[(__VU - 1) % data.tokens.length];
  const url = `${WS_URL}/socket.io/?EIO=4&transport=websocket&channelId=${data.channelId}`;
  let reported = false;
  const report = (ok) => {
    if (!reported) wsConnectOk.add(ok);
    reported = true;
  };

  // El gateway autentica el upgrade (header o ?token=); messaging vuelve a
  // validar el token que llega en el connect de Socket.IO ("40{auth}").
  const params = { headers: { authorization: `Bearer ${token}` } };
  const res = ws.connect(url, params, (socket) => {
    socket.on('message', (msg) => {
      if (msg === '2') {
        socket.send('3');
      } else if (msg.startsWith('0')) {
        socket.send(`40${JSON.stringify({ token })}`);
      } else if (msg.startsWith('40')) {
        report(true);
      } else if (msg.startsWith('44')) {
        report(false);
        console.error(`socket rechazado: ${msg.slice(2, 200)}`);
        socket.close();
      } else if (msg.startsWith('42')) {
        const [type, event] = JSON.parse(msg.slice(2));
        if (type !== 'message.created' || typeof event?.content !== 'string') return;
        if (!event.content.startsWith(MARK)) return;
        const sentAt = Number(event.content.slice(MARK.length));
        if (Number.isFinite(sentAt)) {
          deliveryLatency.add(Date.now() - sentAt);
          wsReceived.add(1);
        }
      }
    });
    socket.on('error', (e) => console.error(`error de socket: ${e.error()}`));
    socket.setTimeout(() => socket.close(), LISTEN_SECONDS * 1000);
  });

  report(false);
  check(res, { 'handshake websocket 101': (r) => r && r.status === 101 });
}

export function send(data) {
  const token = data.tokens[Math.floor(Math.random() * data.tokens.length)];
  const res = request('POST', `/channels/${data.channelId}/messages`, token, {
    clientMsgId: crypto.randomUUID(),
    content: `${MARK}${Date.now()}`,
  }, 'send_message', CHAT_URL);
  if (check(res, { 'mensaje aceptado (2xx)': (r) => r.status >= 200 && r.status < 300 })) {
    messagesSent.add(1);
  }
}

export function history(data) {
  const token = data.tokens[Math.floor(Math.random() * data.tokens.length)];
  const res = request('GET', `/channels/${data.channelId}/messages?limit=50`, token, undefined, 'history', CHAT_URL);
  check(res, { 'historial 200': (r) => r.status === 200 });
}

export function handleSummary(data) {
  const out = __ENV.SUMMARY_FILE || `/results/summary-${RUN_ID}.json`;
  // setup_data trae los access tokens de los usuarios: no se guarda.
  const { setup_data: _tokens, ...rest } = data;
  return {
    [out]: JSON.stringify(rest, null, 2),
    stdout: textSummary(data),
  };
}

function metric(data, name, stat) {
  const m = data.metrics[name];
  if (!m) return 'n/d';
  const v = m.values[stat];
  return v === undefined ? 'n/d' : v;
}

function ms(v) {
  return typeof v === 'number' ? `${v.toFixed(1)} ms` : v;
}

function textSummary(data) {
  const sent = metric(data, 'messages_sent', 'count');
  const received = metric(data, 'ws_messages_received', 'count');
  const expected = typeof sent === 'number' ? sent * USERS : 'n/d';
  const lines = [
    '',
    `Corrida ${RUN_ID} contra ${CHAT_URL}: ${USERS} usuarios conectados, ${SEND_RATE} msg/s, ${HISTORY_RATE} lecturas/s, ${HOLD_SECONDS}s sostenidos`,
    `  mensajes enviados:          ${sent}`,
    `  entregas por socket:        ${received} de ${expected} esperadas`,
    `  entrega WS p50/p95/p99/max: ${ms(metric(data, 'ws_delivery_latency', 'med'))} / ${ms(metric(data, 'ws_delivery_latency', 'p(95)'))} / ${ms(metric(data, 'ws_delivery_latency', 'p(99)'))} / ${ms(metric(data, 'ws_delivery_latency', 'max'))}`,
    `  POST mensaje p50/p95/p99:   ${ms(metric(data, 'http_req_duration{name:send_message}', 'med'))} / ${ms(metric(data, 'http_req_duration{name:send_message}', 'p(95)'))} / ${ms(metric(data, 'http_req_duration{name:send_message}', 'p(99)'))}`,
    `  GET historial p50/p95/p99:  ${ms(metric(data, 'http_req_duration{name:history}', 'med'))} / ${ms(metric(data, 'http_req_duration{name:history}', 'p(95)'))} / ${ms(metric(data, 'http_req_duration{name:history}', 'p(99)'))}`,
    `  errores HTTP:               ${(metric(data, 'http_req_failed', 'rate') * 100).toFixed(2)} %`,
    `  sockets conectados OK:      ${(metric(data, 'ws_connect_ok', 'rate') * 100).toFixed(2)} %`,
    '',
    'Umbrales:',
  ];
  for (const [name, m] of Object.entries(data.metrics)) {
    if (!m.thresholds) continue;
    for (const [expr, t] of Object.entries(m.thresholds)) {
      lines.push(`  ${t.ok ? 'OK  ' : 'FALLA'} ${name} ${expr}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}
