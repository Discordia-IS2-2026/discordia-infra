#!/usr/bin/env node
// Pobla Discordia con una demo masiva para el checkpoint final.
//
// Dos fases:
//   1. API (gateway): usuarios, perfiles, amigos, servidores, membresías, roles,
//      canales y los mensajes "vitrina" más recientes. Pasa por la lógica real.
//   2. Historial: genera en OUT_DIR los archivos que fechan todo hacia atrás
//      (HISTORY_DAYS, 120 por defecto; las métricas llegan a 90 días):
//        users.sql    -> base `discordia`: alta de usuarios y rol staff de AdminDemo
//        servers.sql  -> base `discordia_servers`: creación de servidores, canales,
//                        roles e ingresos de miembros (Membership + MembershipJoin)
//        history.cql  -> Cassandra: miles de mensajes con fecha real y reacciones
//      La API no permite fechar en el pasado, por eso esta fase va directo a las bases.
//      Los aplica scripts/seed-demo.sh.
//
// Uso normal (en el EC2): scripts/seed-demo.sh
// Uso directo:            API_URL=http://localhost:3000 OUT_DIR=./out node scripts/seed-demo.mjs
//
// Variables: API_URL, OUT_DIR, DEMO_PASSWORD (Discordia2026), DEMO_DOMAIN (discordia.app),
//            HISTORY_DAYS (120), CASSANDRA_KEYSPACE (discordia_messaging), SEED (42)
//
// Si detecta que la demo ya está cargada, no crea nada ni genera archivos (sale con 3).

import { randomUUID, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, createWriteStream } from 'node:fs';
import { join } from 'node:path';

const API = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const OUT_DIR = process.env.OUT_DIR ?? './seed-demo-out';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Discordia2026';
const DOMAIN = process.env.DEMO_DOMAIN ?? 'discordia.app';
const HISTORY_DAYS = Number(process.env.HISTORY_DAYS ?? 120);
const KEYSPACE = process.env.CASSANDRA_KEYSPACE ?? 'discordia_messaging';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MIN = 60_000;
const T0 = Date.now();
const HISTORY_END = T0 - 30 * MIN; // el historial termina antes de los mensajes de la API

// ---------------------------------------------------------------------------
// PRNG con semilla (la demo sale igual en cada corrida)
// ---------------------------------------------------------------------------

let seed = Number(process.env.SEED ?? 42) >>> 0;
const rand = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const randInt = (a, b) => a + Math.floor(rand() * (b - a + 1));
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const chance = (p) => rand() < p;
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const sample = (arr, n) => shuffle(arr).slice(0, Math.max(0, Math.min(n, arr.length)));
const weighted = (items, weightOf) => {
  const total = items.reduce((s, it) => s + weightOf(it), 0);
  let r = rand() * total;
  for (const it of items) {
    r -= weightOf(it);
    if (r <= 0) return it;
  }
  return items[items.length - 1];
};

// ---------------------------------------------------------------------------
// Personas
// ---------------------------------------------------------------------------

const MAIN = {
  valen: { name: 'Valen', bio: 'Organizo el club de programación. Fan de TypeScript y el mate amargo.', status: 'Preparando la demo final', emoji: '🚀' },
  martu: { name: 'Martu', bio: 'Estudiante de Sistemas. Backend, bases de datos y café.', status: 'Estudiando para el final', emoji: '📚' },
  nico: { name: 'Nico', bio: 'Gamer de noche, dev de día.', status: 'Jugando rankeds', emoji: '🎮' },
  cami: { name: 'Cami', bio: 'Diseño UX/UI. Si no es accesible, no está terminado.', status: 'En Figma', emoji: '🎨' },
  lucho: { name: 'Lucho', bio: 'DevOps. Si funciona en mi máquina, va a producción.', status: null, emoji: null },
  juli: { name: 'Juli', bio: 'Mobile con React Native. Siempre con música.', status: 'Escuchando lo-fi', emoji: '🎧' },
  tomi: { name: 'Tomi', bio: 'Recién llegado al club.', status: null, emoji: null },
  admin: { name: 'AdminDemo', bio: 'Cuenta de staff para el backoffice.', status: null, emoji: null },
};

const EXTRA_HANDLES = [
  'agus_dev', 'bauti.gg', 'belu.codes', 'caro_ux', 'dani_py', 'emi_rust', 'facu_ops', 'flor.art',
  'fran_js', 'gabi.data', 'guille_k8s', 'iara.mobile', 'joaco_fps', 'lau.qa', 'lola.music', 'lu_frontend',
  'maca.design', 'male_sec', 'manu.java', 'mati_go', 'meli_ml', 'mica_lofi', 'nacho.cloud', 'naty_dev',
  'pau.figma', 'pedro_rpg', 'pili.notes', 'rama.linux', 'rochi.react', 'santi_moba', 'sol.backend', 'tincho_api',
  'vale_css', 'vicky.ai', 'xime.db', 'yago.games', 'zoe_tester', 'ale.infra', 'bruno_speedrun', 'ceci.writer',
  'dario_sre', 'eli.vue', 'fede_gamer', 'gonza.ts', 'hernan.sql', 'ines.ux', 'kevin_lan', 'luz.study',
];

const EXTRA_BIOS = [
  'Estudiante de Ingeniería en Sistemas.', 'Frontend dev. React y mucho café ☕', 'Backend con Node y Go.',
  'Me gustan los juegos indie y el pixel art.', 'Aprendiendo Python de a poco.', 'QA de día, gamer de noche.',
  'Diseño de interfaces y accesibilidad.', 'Infra, Kubernetes y monitoreo.', 'Data y machine learning.',
  'Músico y programador.', 'Speedrunner amateur.', 'Linux desde 2015 🐧', 'Fan del open source.',
  'Mobile dev con Flutter y React Native.', 'Seguridad informática y CTFs.', null, null,
];

const EXTRA_STATUSES = [
  ['Codeando', '💻'], ['En clase', '🎓'], ['Jugando', '🎮'], ['Escuchando música', '🎵'], ['De vacaciones', '🏖️'],
  ['Debuggeando...', '🐛'], ['Tomando mate', '🧉'], ['En una reunión', '📅'], ['Estudiando', '📖'],
  ['Disponible para charlar', '💬'], ['Haciendo deploy', '🚢'], ['AFK', '😴'],
];

const PEOPLE = { ...MAIN };
for (const handle of EXTRA_HANDLES) {
  const status = chance(0.6) ? pick(EXTRA_STATUSES) : [null, null];
  PEOPLE[handle] = { name: handle, bio: pick(EXTRA_BIOS), status: status[0], emoji: status[1] };
}
const EXTRAS = [...EXTRA_HANDLES];
const emailOf = (key) => `${key.replace(/[^a-z0-9]/gi, '')}.demo@${DOMAIN}`;

// ---------------------------------------------------------------------------
// Servidores: estructura, crecimiento y ritmo de actividad
// ---------------------------------------------------------------------------
// startDays: hace cuántos días se creó. members: tamaño final. shape: <1 crece
// rápido al principio, >1 crece hacia el final. rate: mensajes/día a tamaño
// completo. weekend: factor de sábado y domingo. spikes: [desdeDíasAtrás, hastaDíasAtrás, factor].

const SERVERS = [
  {
    key: 'club', name: 'Club de Programación', owner: 'valen', template: 'school', startDays: 120,
    members: 46, shape: 0.8, rate: 45, weekend: 0.7,
    core: ['martu', 'nico', 'cami', 'lucho', 'juli', 'tomi'],
    spikes: [[42, 40, 2.5], [7, 0, 1.6]],
    weights: { general: 6, 'fuera-de-tema': 3, eventos: 1.5, recursos: 0.8, anuncios: 0.25, 'bienvenida-y-reglas': 0.15 },
  },
  {
    key: 'estudio', name: 'Sistemas Distribuidos', owner: 'martu', template: 'study', startDays: 100,
    members: 20, shape: 0.6, rate: 20, weekend: 0.5,
    core: ['valen', 'cami', 'lucho'],
    spikes: [[31, 27, 3], [10, 0, 2]],
    weights: { general: 3, 'ayuda-con-tareas': 4, 'lluvia-de-ideas': 1.5, 'notas-y-recursos': 1, 'bienvenida-y-reglas': 0.1 },
  },
  {
    key: 'gaming', name: 'Noches de Juego', owner: 'nico', template: 'gaming', startDays: 110,
    members: 34, shape: 1.0, rate: 40, weekend: 1.6,
    core: ['valen', 'lucho', 'juli'],
    spikes: [[52, 50, 3]],
    weights: { general: 6, 'clips-y-destacados': 2.5, anuncios: 0.3, 'bienvenida-y-reglas': 0.1 },
  },
  {
    key: 'ux', name: 'Diseño UX/UI', owner: 'cami', template: 'custom', startDays: 75,
    members: 22, shape: 0.9, rate: 14, weekend: 0.6,
    core: ['valen', 'juli'],
    extraChannels: ['portfolios', 'feedback', 'recursos', 'accesibilidad'],
    spikes: [],
    weights: { general: 4, feedback: 3, portfolios: 2, recursos: 1, accesibilidad: 1.5 },
  },
  {
    key: 'musica', name: 'Música y Lo-fi', owner: 'juli', template: 'friends', startDays: 60,
    members: 28, shape: 1.2, rate: 18, weekend: 1.4,
    core: ['nico', 'cami'],
    spikes: [],
    weights: { general: 4, 'música': 4, juegos: 1.5 },
  },
  {
    key: 'devops', name: 'DevOps Argentina', owner: 'lucho', template: 'custom', startDays: 45,
    members: 24, shape: 0.7, rate: 16, weekend: 0.5,
    core: ['valen', 'martu', 'nico'],
    extraChannels: ['kubernetes', 'ci-cd', 'incidentes', 'empleos'],
    spikes: [[18, 17, 3.5]],
    weights: { general: 4, kubernetes: 2.5, 'ci-cd': 2.5, incidentes: 1.5, empleos: 1 },
  },
  {
    key: 'hack', name: 'Hackatón Discordia 2026', owner: 'valen', template: 'school', startDays: 25,
    members: 40, shape: 0.5, rate: 55, weekend: 1.2,
    core: ['martu', 'cami', 'juli', 'tomi', 'nico'],
    spikes: [[4, 1, 4]],
    weights: { general: 5, eventos: 3, 'fuera-de-tema': 2, recursos: 1, anuncios: 0.4, 'bienvenida-y-reglas': 0.1 },
  },
];

const OWNER_ONLY = new Set(['anuncios', 'bienvenida-y-reglas']);

// ---------------------------------------------------------------------------
// Textos del historial
// ---------------------------------------------------------------------------

const GENERIC = [
  'jajaja', 'jaja buenísimo', 'tal cual', '¡gracias!', 'de una', 'me sumo', 'qué grande', 'buen día gente ☀️',
  'buenas noches 🌙', '¿alguien anda por acá?', 'ahí lo veo', 'no sabía eso, gracias', 'jajaja no puedo',
  'coincido', 'ni idea la verdad', 'mañana lo pruebo', 'genial 🙌', 'qué bueno!', 'uff, re cansado hoy',
  '+1', 'totalmente', 'buena pregunta', 'eso mismo pensaba', '¿y cómo les fue?', 'me encanta esta comunidad ❤️',
  'llegué tarde jaja', 'sí sí, ya está', 'perdón, me colgué', 'ahora sí funcionó', 'gracias por la ayuda 🙏',
  'jajaja literal', 'eso', 'qué lindo', 'después les cuento', 'alguien más con sueño?', 'bien ahí 👏',
];

const REPLIES = [
  'Totalmente de acuerdo', 'Jaja sí, me pasó lo mismo', 'Gracias, me sirvió un montón', '¿Seguro? Yo lo vi distinto',
  'Exacto, eso decía', 'Buenísimo, lo anoto', 'Ahh ahora entiendo', 'No sabía, gracias por el dato',
  '¿Tenés el link?', 'Me pasa igual 😅', 'Dale, lo probamos', 'Eso es clave', 'Jajaja tal cual',
];

const POOLS = {
  club: [
    '¿Alguien sabe por qué mi useEffect se ejecuta dos veces?', 'Es el StrictMode en desarrollo, en producción no pasa',
    'Hoy aprendí que `Array.prototype.at(-1)` existe 🤯', '¿Qué opinan de Bun vs Node?', 'Prefiero pnpm, es mucho más rápido',
    'Subí mi primer PR a un proyecto open source 🎉', '¿Recomiendan algún curso de TypeScript?', 'La doc oficial de TS es lo mejor',
    '¿Tabs o espacios? 👀', 'Espacios y Prettier, sin discusión', '¿Cómo manejan los errores en Express?',
    'Un middleware de errores al final y listo', 'Me volví loco con un bug de zona horaria todo el día', 'Siempre guardá en UTC',
    '¿Alguien usó Prisma con Postgres?', 'Sí, las migraciones están muy bien', 'Git rebase o merge?', 'Rebase en tu rama, merge en main',
    'Les dejo un artículo sobre clean code', '¿Cuándo es la próxima meetup?', 'Hoy hacemos code review en vivo a las 20 h',
    'Mi código funciona y no sé por qué 😂', 'Recomiendo mucho el libro "The Pragmatic Programmer"', '¿Alguien probó Vitest? Es rapidísimo',
    'Estoy armando un bot para el server', '¿Qué editor usan? VS Code, Neovim?', 'Neovim con LazyVim 🔥', 'Pasé todos los tests 🟢',
    'Alguien me explica closures como si tuviera 5 años', 'Hoy deployé mi portfolio, ¿feedback?', 'Recién termino el challenge de Advent of Code',
    '¿Cómo empiezo con testing?', 'Arrancá con tests unitarios de funciones puras', 'Odio los merge conflicts 😩',
    'Docker me salvó la vida otra vez', '¿REST o GraphQL para un proyecto chico?', 'REST, sin dudas, más simple',
  ],
  estudio: [
    '¿Alguien tiene el resumen de consistencia eventual?', 'El teorema CAP entra seguro en el parcial', '¿Qué diferencia hay entre Raft y Paxos?',
    'Raft es más fácil de entender, por eso se diseñó', 'Relojes de Lamport vs relojes vectoriales, ¿alguien los explica?',
    'Los vectoriales detectan concurrencia, Lamport no', '¿Hacemos sesión de estudio hoy a las 18?', 'Subí mis apuntes a notas-y-recursos',
    'El ejercicio 4 del TP no me cierra', '¿Two-phase commit bloquea si cae el coordinador?', 'Sí, por eso existe three-phase commit',
    '¿Quién hizo el TP de MapReduce?', '¿Entra sharding en el final?', 'El profe dijo que entra todo lo de replicación',
    'Les paso un video que explica gossip protocols', 'No entiendo quorum de lectura y escritura', 'R + W > N y tenés consistencia fuerte',
    '¿Alguien tiene parciales viejos?', 'Mañana repasamos en la sala de estudio 1', 'Aprobé el parcial!! 🎉', 'Gracias a todos por la ayuda',
    '¿Cuándo es la fecha del final?', 'Hice un diagrama de la elección de líder, ¿lo comparto?', 'Byzantine fault tolerance me quema la cabeza',
  ],
  gaming: [
    '¿Quién se suma a una partida?', 'Esta noche rankeds a las 22', 'GG muchachos 🏆', 'Casi ganamos, faltó nada', 'Me tiró el servidor otra vez',
    '¿Alguien jugó el nuevo indie que salió?', 'Está en oferta en Steam', 'Ese clutch fue increíble', 'Necesitamos un support',
    '¿Armamos torneo el sábado?', 'Lag, lag everywhere', 'Subí el clip a clips-y-destacados', 'Me falta un logro para el 100%',
    '¿Qué juegos cooperativos recomiendan?', 'It Takes Two es buenísimo', 'Esta season está rota la meta', '¿Server de Minecraft?',
    'Ya está arriba el server, pasen', 'Perdí 3 seguidas, me voy a dormir 😭', 'Speedrun nuevo PB 🔥', 'Hoy no juego, tengo parcial',
    '¿A qué hora arrancamos?', 'Voy cargando el juego', 'Ese jefe final es imposible', 'Al fin lo pasé!!',
  ],
  ux: [
    'Les comparto mi portfolio, acepto críticas', 'El contraste de ese botón no pasa WCAG AA', '¿Figma o Penpot?',
    'Hice un rediseño de la pantalla de login', 'Me encanta esa paleta', '¿Cómo presentan un case study?', 'Problema, proceso, solución y métricas',
    'Recomiendo "Refactoring UI"', 'El espaciado de 8 px cambió mi vida', '¿Alguien hizo tests de usabilidad remotos?',
    'Prueben con 5 usuarios, ya encuentran la mayoría de los problemas', 'El modo oscuro no es solo invertir colores', 'Feedback: el CTA está muy escondido',
    'Las fuentes variables son lo más', 'Armé un design system chiquito en Figma', 'Los lectores de pantalla odian los div con onClick',
    '¿Qué tamaño mínimo para targets táctiles?', '44x44 según Apple, 48 según Material', 'Gracias por el feedback, lo ajusto',
  ],
  musica: [
    'Pasen temas para codear 🎧', 'Lo-fi hip hop siempre', 'Recomiendo el último disco de Khruangbin', '¿Alguien toca algún instrumento?',
    'Yo guitarra hace 10 años', 'Hice una playlist colaborativa, sumen temas', 'Ese tema me trae recuerdos', 'Synthwave para la noche 🌆',
    '¿Vieron el recital de anoche?', 'Estoy aprendiendo a producir con Ableton', 'Ese bajo está tremendo', 'Temazo 🔥',
    'Hoy toca jazz', '¿Juegos con buena banda sonora?', 'Hollow Knight, sin dudas', 'Celeste también', 'Ponemos música en el canal de voz?',
  ],
  devops: [
    '¿Helm o Kustomize?', 'Kustomize para cosas simples, Helm si vas a distribuir', 'Se cayó prod un viernes, clásico 🔥',
    'Postmortem del incidente subido', 'GitHub Actions o GitLab CI?', 'Terraform state remoto en S3 + lock en DynamoDB', '¿Cómo monitorean costos en AWS?',
    'Prometheus + Grafana y listo', 'Los readiness probes mal configurados me mataron', 'Busco gente para un puesto SRE semi senior',
    'Docker multi-stage reduce muchísimo la imagen', '¿Alguien usa ArgoCD?', 'GitOps es el camino', 'Rotar secretos no es opcional',
    'Hoy migramos a ARM y bajamos 30% el costo', 'El pipeline tarda 40 minutos, ayuda 😭', 'Cacheá las dependencias entre jobs',
    '¿Logs centralizados con Loki?', 'Alerta: no hagan `kubectl delete` sin mirar el contexto', 'Feliz viernes sin deploys 🙏',
  ],
  hack: [
    '¿Alguien busca equipo? Somos 2', 'Nos falta alguien de frontend', '¿Cuál es la temática de la hackatón?', 'Ya subimos el repo del proyecto',
    'Estamos a full con el MVP 💪', '¿Hasta qué hora se puede entregar?', 'Los mentores están en el canal de voz Salón', 'Nos quedamos sin café ☕',
    'Funciona la demo!!!', 'Último commit antes del deadline', '¿Se puede usar IA para el proyecto?', 'El jurado pasa a las 18',
    'Qué nervios la presentación', 'Ganamos el premio del público 🏆', 'Gracias a la organización, estuvo increíble', 'Subí las fotos del evento',
    '¿Alguien tiene un adaptador HDMI?', 'Pizza llegó 🍕', 'Armamos el pitch en 5 minutos jaja', 'Nos vemos el año que viene!',
  ],
};
const ANNOUNCEMENTS = [
  '📣 Recordatorio: lean las reglas del servidor', '📣 Nuevos canales disponibles, pasen a ver', '📣 Esta semana hay evento, atentos',
  '📣 Gracias por ser tantos, ¡vamos creciendo!', '📣 Mantenimiento programado el domingo', '📣 Encuesta de la semana en #general',
];
const EXTRA_CHANNEL_LINES = {
  portfolios: ['Mi portfolio nuevo, ¿qué les parece?', 'Le cambié la home al portfolio', 'Subí un case study nuevo'],
  feedback: ['¿Feedback sobre este flujo de onboarding?', 'Mejoraría la jerarquía de títulos', 'El formulario tiene demasiados campos'],
  recursos: ['Les dejo una guía de accesibilidad', 'Recurso útil: paleta generada con contraste AA', 'Iconos gratis con licencia MIT'],
  accesibilidad: ['Probé la app con lector de pantalla', 'Ojo con el foco del teclado en los modales', 'aria-label no reemplaza un label visible'],
  kubernetes: ['El pod queda en CrashLoopBackOff', 'Revisá los límites de memoria', 'HPA escalando bien con métricas custom'],
  'ci-cd': ['El build falla solo en CI', 'Probablemente sea una variable de entorno', 'Agregamos tests e2e al pipeline'],
  incidentes: ['🔴 Latencia alta en la API', '🟢 Resuelto, era un índice faltante', 'Postmortem en el doc del equipo'],
  empleos: ['Búsqueda: DevOps Jr, remoto', 'Mi empresa busca SRE, escríbanme', '¿Alguien conoce consultoras de infra?'],
};

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const sessions = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ApiError extends Error {
  constructor(method, path, status, body) {
    super(`${method} ${path} -> ${status}: ${typeof body === 'string' ? body : JSON.stringify(body)}`);
    this.status = status;
    this.body = body;
  }
}

async function raw(method, path, { token, body } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = text;
    try { data = text ? JSON.parse(text) : null; } catch { /* texto plano */ }
    if (res.status === 429 && attempt < 8) {
      const wait = Number(res.headers.get('retry-after')) || 30;
      console.log(`   rate limit en ${path}, espero ${wait}s...`);
      await sleep(wait * 1000);
      continue;
    }
    if (!res.ok) throw new ApiError(method, path, res.status, data);
    return data;
  }
}

async function api(who, method, path, body) {
  const s = sessions[who];
  try {
    return await raw(method, path, { token: s.access, body });
  } catch (err) {
    if (err.status !== 401) throw err;
    const r = await raw('POST', '/auth/refresh', { body: { refresh_token: s.refresh } });
    s.access = r.access_token;
    return raw(method, path, { token: s.access, body });
  }
}

async function optional(label, fn) {
  try {
    return await fn();
  } catch (err) {
    console.warn(`   ! ${label}: ${err.message}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Helpers de dominio
// ---------------------------------------------------------------------------

async function registerOrLogin(key) {
  const p = PEOPLE[key];
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const s = await raw('POST', '/auth/register', { body: { name: p.name, email: emailOf(key), password: PASSWORD } });
      sessions[key] = { id: s.user.id, access: s.access_token, refresh: s.refresh_token };
      return 'new';
    } catch (err) {
      if (err.status !== 409) throw err;
    }
    // 409: o la cuenta demo ya existe (login), o el nombre lo usa otra persona (sufijo).
    try {
      const s = await raw('POST', '/auth/login', { body: { email: emailOf(key), password: PASSWORD } });
      if (!s.access_token) throw new Error(`${p.name} tiene 2FA activo`);
      sessions[key] = { id: s.user.id, access: s.access_token, refresh: s.refresh_token };
      p.name = s.user.name;
      return 'existing';
    } catch (err) {
      if (err.status !== 401) throw err;
      p.name = `${PEOPLE[key].name.replace(/_\d+$/, '')}_${randInt(10, 99)}`;
    }
  }
  throw new Error(`No se pudo registrar ${key}`);
}

const uid = (key) => sessions[key].id;
const mention = (key) => `<@${uid(key)}>`;

async function send(who, channelId, content, extra = {}) {
  return api(who, 'POST', `/channels/${channelId}/messages`, { clientMsgId: randomUUID(), content, ...extra });
}
async function react(who, channelId, messageId, emoji) {
  return optional(`reacción ${emoji}`, () =>
    api(who, 'PUT', `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`));
}
async function pin(who, channelId, messageId) {
  return optional('fijar', () => api(who, 'PUT', `/channels/${channelId}/pins/${messageId}`));
}

async function loadChannels(server) {
  const channels = await api(server.owner, 'GET', `/servers/${server.id}/channels`);
  server.channels = Object.fromEntries(channels.map((c) => [c.name, c]));
  server.textChannels = channels.filter((c) => c.type === 'TEXT').map((c) => c.name);
}

async function membershipMap(server) {
  const map = {};
  let cursor = null;
  do {
    const q = `limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const page = await api(server.owner, 'GET', `/servers/${server.id}/members?${q}`);
    for (const m of page.data) map[m.userId] = m.membershipId;
    cursor = page.nextCursor;
  } while (cursor);
  return map;
}

async function createRole(server, name, permissions, members) {
  const role = await api(server.owner, 'POST', `/servers/${server.id}/roles`, { name });
  await api(server.owner, 'PUT', `/servers/${server.id}/roles/${role.id}/permissions`, { permissions });
  const memberships = await membershipMap(server);
  for (const key of members) {
    const membershipId = memberships[uid(key)];
    if (membershipId) await api(server.owner, 'PUT', `/servers/${server.id}/members/${membershipId}/roles/${role.id}`);
  }
  console.log(`   + rol "${name}" en ${server.name} (${members.length} miembros)`);
  return role;
}

async function topic(server, channelName, text) {
  const ch = server.channels[channelName];
  if (ch) await optional(`tema de #${channelName}`, () =>
    api(server.owner, 'PATCH', `/servers/${server.id}/channels/${ch.id}`, { topic: text }));
}

const chan = (server, name) => {
  const ch = server.channels[name];
  if (!ch) throw new Error(`El servidor "${server.name}" no tiene el canal #${name}`);
  return ch.id;
};

// ---------------------------------------------------------------------------
// Plan de membresías y fechas (determinístico)
// ---------------------------------------------------------------------------

function planMemberships() {
  const used = new Map(EXTRAS.map((k) => [k, 0]));
  for (const s of SERVERS) {
    s.startMs = T0 - s.startDays * DAY - randInt(0, 10) * HOUR;
    // Los extras menos usados primero, así casi todos quedan en 2-3 servidores.
    const needed = s.members - 1 - s.core.length;
    const extras = shuffle(EXTRAS).sort((a, b) => used.get(a) - used.get(b)).slice(0, needed);
    for (const k of extras) used.set(k, used.get(k) + 1);
    s.memberKeys = [s.owner, ...s.core, ...extras];
    s.joins = { [s.owner]: s.startMs };
    for (const k of s.core) s.joins[k] = s.startMs + randInt(5, 72 * 60) * MIN;
    if (s.key === 'club') s.joins.tomi = T0 - 3 * DAY - randInt(0, 12) * HOUR; // "recién llegado"
    // u^(1/shape): con shape < 1 los ingresos se concentran al principio, con > 1 al final.
    const span = HISTORY_END - s.startMs - 2 * HOUR;
    for (const k of extras) s.joins[k] = s.startMs + HOUR + Math.floor(span * Math.pow(rand(), 1 / s.shape));
  }
}

// ---------------------------------------------------------------------------
// TimeUUID v1 con fecha arbitraria
// ---------------------------------------------------------------------------

const GREGORIAN_OFFSET = 12219292800000n;
function timeuuid(ms) {
  const t = (BigInt(Math.floor(ms)) + GREGORIAN_OFFSET) * 10000n + BigInt(randInt(0, 9999));
  const low = (t & 0xffffffffn).toString(16).padStart(8, '0');
  const mid = ((t >> 32n) & 0xffffn).toString(16).padStart(4, '0');
  const hi = (((t >> 48n) & 0x0fffn) | 0x1000n).toString(16).padStart(4, '0');
  const b = randomBytes(8);
  const clock = (((b[0] & 0x3f) | 0x80) << 8 | b[1]).toString(16).padStart(4, '0');
  b[2] |= 0x01; // nodo aleatorio (bit multicast)
  const node = b.subarray(2, 8).toString('hex');
  return `${low}-${mid}-${hi}-${clock}-${node}`;
}
const bucketOf = (ms) => { const d = new Date(ms); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
const pgTs = (ms) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
const cq = (s) => `'${s.replace(/'/g, "''")}'`;

// Actividad por hora local (Argentina, UTC-3): poco de madrugada, pico a la noche.
const LOCAL_HOUR_WEIGHTS = [3, 2, 1, 0.5, 0.3, 0.3, 0.5, 1, 2, 3, 4, 4, 5, 5, 4, 4, 5, 6, 7, 8, 9, 9, 8, 5];
const HOURS = [...Array(24).keys()];

// ---------------------------------------------------------------------------
// Generación del historial
// ---------------------------------------------------------------------------

async function generateHistory() {
  mkdirSync(OUT_DIR, { recursive: true });
  const cql = createWriteStream(join(OUT_DIR, 'history.cql'));
  const write = (line) => cql.write(line + '\n');
  write(`-- Historial de la demo generado el ${new Date(T0).toISOString()}`);
  write(`CONSISTENCY ONE;`);

  const stats = {};
  let total = 0;
  let reactions = 0;

  for (const s of SERVERS) {
    // Actividad de cada miembro: unos pocos escriben mucho (ley de potencias).
    const activity = {};
    shuffle(s.memberKeys).forEach((k, i) => { activity[k] = 1 / Math.pow(i + 1, 0.85); });
    activity[s.owner] = Math.max(activity[s.owner], 0.6);

    const pool = POOLS[s.key];
    const channels = s.textChannels;
    let count = 0;

    for (let day = Math.floor(s.startMs / DAY) * DAY; day < HISTORY_END; day += DAY) {
      const members = s.memberKeys.filter((k) => s.joins[k] <= day + DAY);
      if (members.length < 2) continue;
      const daysAgo = (T0 - day) / DAY;
      const dow = new Date(day).getUTCDay();
      let factor = Math.pow(members.length / s.members, 0.8) * (dow === 0 || dow === 6 ? s.weekend : 1);
      for (const [from, to, mult] of s.spikes) if (daysAgo <= from + 1 && daysAgo >= to) factor *= mult;
      factor *= 0.6 + rand() * 0.8;
      if (day < s.startMs + 3 * DAY) factor = Math.max(factor, 0.5); // arranque con bienvenida
      let todayTarget = Math.round(s.rate * factor);

      while (todayTarget > 0) {
        const channel = weighted(channels, (c) => s.weights[c] ?? 1);
        const hour = weighted(HOURS, (h) => LOCAL_HOUR_WEIGHTS[h]);
        let t = day + ((hour + 3) % 24) * HOUR + randInt(0, 59) * MIN + randInt(0, 59) * 1000;
        const ownerOnly = OWNER_ONLY.has(channel);
        const length = ownerOnly ? 1 : Math.min(todayTarget, randInt(2, 12));
        const eligible = members.filter((k) => s.joins[k] < t);
        if (eligible.length < (ownerOnly ? 1 : 2)) { todayTarget -= length; continue; }
        const participants = ownerOnly ? [s.owner]
          : sample(eligible, Math.min(eligible.length, randInt(2, 6)));
        const session = [];
        const lines = ownerOnly ? (channel === 'anuncios' ? ANNOUNCEMENTS : ['👋 Bienvenidos, lean las reglas fijadas'])
          : [...pool, ...(EXTRA_CHANNEL_LINES[channel] ?? []), ...(EXTRA_CHANNEL_LINES[channel] ?? [])];

        for (let i = 0; i < length; i++) {
          if (t >= HISTORY_END) break;
          const author = weighted(participants, (k) => activity[k] ?? 0.1);
          const id = timeuuid(t);
          const bucket = bucketOf(t);
          let content = chance(0.35) ? pick(GENERIC) : pick(lines);
          let replyTo = null;
          const mentions = [];
          if (session.length > 0 && chance(0.15)) {
            replyTo = pick(session.slice(-5));
            content = chance(0.5) ? pick(REPLIES) : content;
          }
          if (!ownerOnly && chance(0.06)) {
            const other = pick(participants.filter((k) => k !== author)) ?? pick(eligible);
            if (other && other !== author) { content = `<@${uid(other)}> ${content}`; mentions.push(uid(other)); }
          }
          const cols = ['channel_id', 'bucket', 'message_id', 'author_id', 'content', 'has_poll', 'edited', 'deleted'];
          const vals = [s.channels[channel].id, bucket, id, uid(author), cq(content), 'false', chance(0.03) ? 'true' : 'false', 'false'];
          if (replyTo) { cols.push('reply_to_message_id'); vals.push(replyTo); }
          if (mentions.length) { cols.push('mentions'); vals.push(`{${mentions.join(',')}}`); }
          write(`INSERT INTO ${KEYSPACE}.messages_by_channel (${cols.join(',')}) VALUES (${vals.join(',')});`);
          write(`INSERT INTO ${KEYSPACE}.messages_by_id (message_id,channel_id,bucket,author_id) VALUES (${id},${s.channels[channel].id},${bucket},${uid(author)});`);
          write(`INSERT INTO ${KEYSPACE}.activity_messages_by_server (server_id,bucket,message_id,author_id) VALUES (${s.id},${bucket},${id},${uid(author)});`);
          if (chance(ownerOnly ? 0.8 : 0.18)) {
            const emojis = sample(['👍', '😂', '❤️', '🔥', '🎉', '👀', '🙌', '💯', '😮', '✅'], randInt(1, 3));
            for (const emoji of emojis) {
              for (const k of sample(eligible.filter((x) => x !== author), randInt(1, ownerOnly ? 12 : 5))) {
                write(`INSERT INTO ${KEYSPACE}.reactions_by_message (message_id,emoji,user_id,added_at) VALUES (${id},${cq(emoji)},${uid(k)},${timeuuid(Math.min(t + randInt(1, 120) * MIN, HISTORY_END))});`);
                reactions++;
              }
            }
          }
          session.push(id);
          count++;
          t += randInt(8, 240) * 1000;
        }
        todayTarget -= length;
      }
    }
    stats[s.name] = count;
    total += count;
  }

  await new Promise((resolve, reject) => cql.end((err) => (err ? reject(err) : resolve())));

  // --- SQL: base discordia (users) ---
  const userDates = {};
  for (const key of Object.keys(PEOPLE)) {
    const joins = SERVERS.map((s) => s.joins[key]).filter(Boolean);
    const first = joins.length ? Math.min(...joins) : T0 - randInt(5, 30) * DAY;
    userDates[key] = Math.max(T0 - (HISTORY_DAYS + 30) * DAY, first - randInt(1, 120) * HOUR);
  }
  userDates.admin = T0 - (HISTORY_DAYS + 10) * DAY;
  const usersSql = [
    '-- Fechas de alta de los usuarios de la demo y rol staff de AdminDemo',
    'BEGIN;',
    'UPDATE users AS u SET created_at = v.t, updated_at = v.t FROM (VALUES',
    Object.entries(userDates).map(([k, ms]) => `  ('${uid(k)}'::uuid, '${new Date(ms).toISOString()}'::timestamptz)`).join(',\n'),
    ') AS v(id, t) WHERE u.id = v.id;',
    `UPDATE users SET role = 'staff' WHERE id = '${uid('admin')}';`,
    'COMMIT;',
  ].join('\n');
  writeFileSync(join(OUT_DIR, 'users.sql'), usersSql + '\n');

  // --- SQL: base discordia_servers ---
  const serverRows = SERVERS.map((s) => `  ('${s.id}', '${pgTs(s.startMs)}'::timestamp)`).join(',\n');
  const joinRows = SERVERS.flatMap((s) =>
    s.memberKeys.map((k) => `  ('${s.id}', '${uid(k)}', '${pgTs(s.joins[k])}'::timestamp)`)).join(',\n');
  const serversSql = `-- Fechas de servidores, canales, roles e ingresos de la demo
BEGIN;
CREATE TEMP TABLE demo_servers (id text, t timestamp) ON COMMIT DROP;
INSERT INTO demo_servers VALUES
${serverRows};
CREATE TEMP TABLE demo_joins (server_id text, user_id text, t timestamp) ON COMMIT DROP;
INSERT INTO demo_joins VALUES
${joinRows};
UPDATE "Server" AS s SET "createdAt" = d.t FROM demo_servers d WHERE s.id = d.id;
UPDATE "ServerCreation" AS s SET "createdAt" = d.t FROM demo_servers d WHERE s.id = d.id;
UPDATE "Channel" AS c SET "createdAt" = d.t FROM demo_servers d WHERE c."serverId" = d.id AND c."type"::text <> 'THREAD';
UPDATE "Category" AS c SET "createdAt" = d.t FROM demo_servers d WHERE c."serverId" = d.id;
UPDATE "Role" AS r SET "createdAt" = d.t FROM demo_servers d WHERE r."serverId" = d.id;
UPDATE "Membership" AS m SET "joinedAt" = j.t FROM demo_joins j WHERE m."serverId" = j.server_id AND m."userId" = j.user_id;
UPDATE "MembershipJoin" AS m SET "joinedAt" = j.t FROM demo_joins j WHERE m."serverId" = j.server_id AND m."userId" = j.user_id;
COMMIT;
`;
  writeFileSync(join(OUT_DIR, 'servers.sql'), serversSql);

  return { stats, total, reactions };
}

// ---------------------------------------------------------------------------
// Fase 1: API
// ---------------------------------------------------------------------------

async function main() {
  console.log(`Poblando demo contra ${API}\n`);
  await raw('GET', '/livez').catch(() => { throw new Error(`No responde ${API}/livez: ¿API_URL correcta?`); });

  console.log(`1. Usuarios (${Object.keys(PEOPLE).length})`);
  let created = 0;
  for (const key of Object.keys(PEOPLE)) if ((await registerOrLogin(key)) === 'new') created++;
  console.log(`   ${created} nuevos, ${Object.keys(PEOPLE).length - created} ya existían`);

  const mine = await api('valen', 'GET', '/servers/me');
  if (mine.data.some((s) => s.name === SERVERS[0].name)) {
    console.log(`\nLa demo ya está cargada (Valen ya tiene "${SERVERS[0].name}"). No se creó nada.`);
    process.exit(3);
  }

  planMemberships();

  console.log('2. Perfiles');
  for (const [key, p] of Object.entries(PEOPLE)) {
    await api(key, 'PUT', '/users/me', {
      name: p.name, bio: p.bio, avatar_url: null, custom_status: p.status, custom_status_emoji: p.emoji,
    });
  }

  console.log('3. Amigos');
  const pairs = new Set();
  const addPair = (a, b) => { if (a !== b && !pairs.has(`${b}|${a}`)) pairs.add(`${a}|${b}`); };
  for (const [a, b] of [['valen', 'martu'], ['valen', 'nico'], ['valen', 'cami'], ['valen', 'juli'],
    ['martu', 'cami'], ['martu', 'lucho'], ['nico', 'lucho'], ['nico', 'juli'], ['cami', 'juli']]) addPair(a, b);
  for (const k of Object.keys(MAIN).filter((k) => k !== 'admin' && k !== 'tomi')) {
    for (const e of sample(EXTRAS, randInt(4, 9))) addPair(k, e);
  }
  for (let i = 0; i < 60; i++) addPair(pick(EXTRAS), pick(EXTRAS));
  for (const pair of pairs) {
    const [a, b] = pair.split('|');
    await optional(`amistad ${a}-${b}`, async () => {
      await api(a, 'POST', '/users/me/friends/requests', { user_id: uid(b) });
      await api(b, 'POST', `/users/me/friends/requests/${uid(a)}/accept`);
    });
  }
  for (const k of ['tomi', 'lucho', ...sample(EXTRAS.filter((e) => !pairs.has(`valen|${e}`)), 3)]) {
    await optional('solicitud pendiente', () => api(k, 'POST', '/users/me/friends/requests', { user_id: uid('valen') }));
  }
  console.log(`   ${pairs.size} amistades + 5 solicitudes pendientes para Valen`);

  console.log('4. Servidores');
  const S = {};
  for (const s of SERVERS) {
    const server = await api(s.owner, 'POST', '/servers', { name: s.name, template: s.template });
    Object.assign(s, { id: server.id });
    S[s.key] = s;
    await loadChannels(s);
    for (const name of s.extraChannels ?? []) {
      await api(s.owner, 'POST', `/servers/${s.id}/channels`, { name, type: 'TEXT' });
    }
    if (s.extraChannels) await loadChannels(s);
    const invite = await api(s.owner, 'POST', `/servers/${s.id}/invites`, {});
    s.invite = invite.code;
    // Ingresan en el orden de sus fechas planificadas.
    const order = s.memberKeys.slice(1).sort((a, b) => s.joins[a] - s.joins[b]);
    for (const k of order) await api(k, 'POST', `/invites/${s.invite}/join`);
    console.log(`   + ${s.name}: ${s.memberKeys.length} miembros, ${s.textChannels.length} canales de texto`);
  }

  console.log('5. Roles');
  const { club, estudio, gaming, ux, musica, devops, hack } = S;
  const extrasIn = (s, n) => sample(s.memberKeys.filter((k) => EXTRAS.includes(k)), n);
  const MOD = ['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'CREATE_INVITES', 'MANAGE_MESSAGES',
    'PIN_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE', 'MANAGE_EMOJIS'];
  const BASIC = ['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE'];
  await createRole(club, 'Moderación', MOD, ['martu', ...extrasIn(club, 2)]);
  const mentores = await createRole(club, 'Mentores', [...BASIC, 'MENTION_ROLES', 'PIN_MESSAGES'], ['cami', 'lucho', ...extrasIn(club, 3)]);
  await createRole(club, 'Frontend', BASIC, ['cami', 'juli', ...extrasIn(club, 12)]);
  await createRole(club, 'Backend', BASIC, ['martu', 'nico', 'lucho', ...extrasIn(club, 12)]);
  await createRole(estudio, 'Tutores', [...BASIC, 'PIN_MESSAGES'], ['valen', ...extrasIn(estudio, 2)]);
  await createRole(gaming, 'Moderación', MOD, ['lucho', ...extrasIn(gaming, 2)]);
  await createRole(gaming, 'Jugadores Pro', BASIC, extrasIn(gaming, 8));
  await createRole(ux, 'Mentores de diseño', [...BASIC, 'PIN_MESSAGES'], extrasIn(ux, 3));
  await createRole(musica, 'DJ', BASIC, ['nico', ...extrasIn(musica, 4)]);
  await createRole(devops, 'SRE', BASIC, ['martu', ...extrasIn(devops, 6)]);
  await createRole(hack, 'Organización', MOD, ['martu', 'cami']);
  await createRole(hack, 'Mentores', [...BASIC, 'MENTION_ROLES'], extrasIn(hack, 5));
  await createRole(hack, 'Participantes', BASIC, extrasIn(hack, 20));

  await topic(club, 'bienvenida-y-reglas', 'Leé las reglas antes de escribir 🙌');
  await topic(club, 'anuncios', 'Novedades del club. Solo staff.');
  await topic(club, 'general', 'Charla libre sobre programación');
  await topic(club, 'eventos', 'Hackatones, meetups y charlas');
  await topic(estudio, 'ayuda-con-tareas', 'Pegá el enunciado y lo vemos entre todos');
  await topic(ux, 'feedback', 'Compartí tu diseño y pedí feedback constructivo');
  await topic(devops, 'incidentes', 'Reportá incidentes con 🔴 y cerralos con 🟢');
  await topic(hack, 'eventos', 'Cronograma y entregas de la hackatón');

  console.log('6. Historial (archivos para las bases)');
  const history = await generateHistory();
  for (const [name, n] of Object.entries(history.stats)) console.log(`   ${name.padEnd(26)} ${n} mensajes`);
  console.log(`   total: ${history.total} mensajes y ${history.reactions} reacciones en ${OUT_DIR}`);

  console.log('7. Mensajes vitrina (recientes, por API)');
  const reglas = chan(club, 'bienvenida-y-reglas');
  const r1 = await send('valen', reglas,
    '¡Bienvenidos al **Club de Programación**! 👋\n\n' +
    '1. Respeto ante todo.\n2. Nada de spam ni autopromoción.\n3. Las dudas van en #general o en un hilo.\n' +
    '4. Compartí código con bloques ```así```.\n5. Divertite aprendiendo.');
  await pin('valen', reglas, r1.messageId);
  for (const k of ['martu', 'nico', 'cami', 'juli', ...extrasIn(club, 6)]) await react(k, reglas, r1.messageId, '✅');
  await send('tomi', reglas, '¡Hola! Recién llego, gracias por la invitación 😄');

  const anuncios = chan(club, 'anuncios');
  const a1 = await send('valen', anuncios,
    '@everyone 📣 El viernes es la **demo final**. Nos juntamos a las 19 h en el canal de voz Salón.');
  for (const k of ['martu', 'nico', 'cami', 'lucho', 'juli', ...extrasIn(club, 10)]) await react(k, anuncios, a1.messageId, '🔥');
  await react('tomi', anuncios, a1.messageId, '🎉');
  await send('martu', anuncios, `<@&${mentores.id}> ¿pueden revisar los PRs pendientes antes del jueves?`);

  const general = chan(club, 'general');
  const g1 = await send('martu', general, '¿Alguien usó Cassandra para guardar mensajes de chat? Estoy viendo cómo particionar por canal.');
  const g2 = await send('lucho', general, 'Sí, particioná por `(channel_id, bucket)` con buckets por tiempo. Si no, las particiones crecen sin límite.', { replyToMessageId: g1.messageId });
  await react('martu', general, g2.messageId, '🙏');
  await send('nico', general, `${mention('lucho')} ¿y para el historial usás timeuuid como clustering key?`);
  await send('lucho', general, 'Exacto, ordenado DESC así la última página sale primero.');
  const g3 = await send('cami', general, 'Cambiando de tema: ya está el nuevo modo oscuro en la web 🌙 ¿Feedback?');
  for (const k of ['valen', 'juli', 'nico', ...extrasIn(club, 4)]) await react(k, general, g3.messageId, '😍');
  await send('juli', general, '¡Quedó hermoso! En mobile también lo tengo andando.', { replyToMessageId: g3.messageId });
  await send('valen', general, `Buenísimo ${mention('cami')} y ${mention('juli')} 👏`);
  const code = await send('nico', general,
    'Les dejo el snippet para reconectar el websocket:\n```ts\nconst backoff = (n: number) => Math.min(30_000, 2 ** n * 500);\n```');
  await pin('martu', general, code.messageId);

  const poll = await optional('encuesta', () => send('valen', general, '', {
    poll: {
      question: '¿Qué tema hacemos en el próximo meetup?',
      answers: [{ text: 'Microservicios', emoji: '🧩' }, { text: 'React Native', emoji: '📱' }, { text: 'IA aplicada', emoji: '🤖' }, { text: 'Seguridad', emoji: '🔐' }],
      allowMultiselect: false,
      durationHours: 24,
    },
  }));
  if (poll) {
    for (const k of ['martu', 'lucho', 'cami', 'juli', 'nico', 'tomi', ...extrasIn(club, 20)]) {
      await optional(`voto de ${k}`, () =>
        api(k, 'PUT', `/channels/${general}/messages/${poll.messageId}/poll/votes`, { answerIds: [weighted([1, 2, 3, 4], (a) => [5, 3, 4, 2][a - 1])] }));
    }
  }

  const h0 = await send('tomi', general, 'Pregunta de novato: ¿cómo levanto el proyecto local con Docker?');
  const thread = await optional('hilo', () =>
    api('tomi', 'POST', `/servers/${club.id}/channels/${general}/threads`, { name: 'Levantar el proyecto local', sourceMessageId: h0.messageId }));
  if (thread) {
    await optional('mensajes del hilo', async () => {
      await send('lucho', thread.id, 'Cloná `discordia-infra` y corré `docker compose --env-file .env.local up -d` 🐳');
      await send('tomi', thread.id, '¿Y las migraciones?');
      await send('lucho', thread.id, 'Corren solas: hay un job `*-migrate` por servicio antes de cada API.');
      await send('tomi', thread.id, '¡Funcionó! Gracias 🙌');
    });
  }

  const rec = await send('valen', chan(club, 'recursos'),
    '📌 Material del club:\n• Guía de Git: https://git-scm.com/book/es/v2\n• MDN Web Docs: https://developer.mozilla.org/es/\n• Docs de React: https://react.dev');
  await pin('valen', chan(club, 'recursos'), rec.messageId);
  await send('cami', chan(club, 'eventos'), '🗓️ **Hackatón de diseño accesible** el 14/12. Equipos de 3. ¿Quién se suma?');
  await send('juli', chan(club, 'eventos'), '¡Yo! ¿Armamos equipo con Tomi?');
  await send('tomi', chan(club, 'eventos'), '¡Dale! 💪');

  const tareas = chan(estudio, 'ayuda-con-tareas');
  await send('martu', tareas, '¿Alguien entendió el ejercicio 3 del TP de consenso? Raft vs Paxos 🤯');
  await send('valen', tareas, 'En Raft el líder replica el log; si no recibe heartbeats, un follower arranca una elección.');
  await send('cami', tareas, 'Esta visualización me salvó: https://raft.github.io');
  await send('lucho', tareas, `${mention('martu')} lo vemos mañana en la sala de estudio si querés.`);
  const n1 = await send('martu', chan(estudio, 'notas-y-recursos'), '📄 Resumen del parcial: teorema CAP, consistencia eventual, relojes de Lamport y vectoriales.');
  await pin('martu', chan(estudio, 'notas-y-recursos'), n1.messageId);

  await send('nico', chan(gaming, 'general'), '¿Hoy a las 22 h partida? Necesitamos uno más.');
  await send('juli', chan(gaming, 'general'), 'Me sumo 🙋');
  const clip = await send('nico', chan(gaming, 'clips-y-destacados'), 'Miren este clutch 1v4 de anoche 🔥🔥');
  for (const k of ['valen', 'juli', 'lucho', ...extrasIn(gaming, 8)]) await react(k, chan(gaming, 'clips-y-destacados'), clip.messageId, '🔥');

  await send('cami', chan(ux, 'feedback'), 'Subí el rediseño del perfil público de Discordia, ¿qué les parece? 🎨');
  await send('juli', chan(ux, 'feedback'), 'Me encanta cómo quedó el estado personalizado debajo del nombre');
  await send('juli', chan(musica, 'música'), 'Playlist para la demo de mañana 🎧 lo-fi + synthwave');
  await send('lucho', chan(devops, 'incidentes'), '🟢 Deploy de la demo final OK. Todos los servicios healthy.');
  const hk = await send('valen', chan(hack, 'anuncios'), '@everyone 🏆 ¡Gracias por participar! Los ganadores se anuncian en la demo final.');
  for (const k of extrasIn(hack, 15)) await react(k, chan(hack, 'anuncios'), hk.messageId, '🎉');

  console.log('8. Mensajes directos');
  const dm = (from, to, content) =>
    optional(`DM ${from}->${to}`, () => api(from, 'POST', '/direct-messages', { recipientId: uid(to), clientMsgId: randomUUID(), content }));
  await dm('valen', 'martu', '¿Llegás con la parte de mensajes fijados para el viernes?');
  await dm('martu', 'valen', 'Sí, ya está mergeada en dev. Me falta probar en mobile.');
  await dm('valen', 'martu', 'Genial, después la vemos juntas en la demo 🙌');
  await dm('nico', 'valen', '¿Me pasás el link de invitación del club para un amigo?');
  await dm('valen', 'nico', `Dale: código ${club.invite}`);
  await dm('cami', 'valen', 'Te dejé los mockups nuevos del perfil público en el drive 🎨');
  await dm('juli', 'nico', '¿Jugamos hoy?');
  await dm('nico', 'juli', '¡De una! 22 h.');
  for (const e of sample(EXTRAS, 12)) {
    await dm(e, 'valen', pick(['¡Hola! Gracias por la invitación al club 🙌', '¿Cuándo es la próxima meetup?', 'Te mandé solicitud de amistad 😄', '¿Me ayudás con un bug después?']));
  }

  const summary = `Cuentas (contraseña para todas: ${PASSWORD}):
${Object.keys(MAIN).map((k) => `  ${PEOPLE[k].name.padEnd(10)} ${emailOf(k)}`).join('\n')}
  + ${EXTRAS.length} cuentas extra: <handle sin puntos ni guiones>.demo@${DOMAIN} (ej. ${emailOf(EXTRAS[0])})

AdminDemo queda como staff al aplicar users.sql (volver a iniciar sesión para que el token tenga el rol).
Invitación al club: ${club.invite}
`;
  writeFileSync(join(OUT_DIR, 'summary.txt'), summary);
  console.log(`\nFase API lista.\n\n${summary}`);
}

main().catch((err) => {
  console.error(`\nError: ${err.message}`);
  process.exit(1);
});
