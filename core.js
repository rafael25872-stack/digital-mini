// Digital mini (iOS): núcleo puro, sem DOM. Os efeitos (abrir URL, timers) são injetados via `env`,
// o que permite testar tudo no Node sem um iPhone. Mesma arquitetura do Digital de desktop:
// texto -> intenção -> plano -> permissões -> execução -> resposta.

export const VERSION = '0.1.0-mini';

export const Risk = Object.freeze({
  SAFE: 'simples', MODIFY: 'modifica', OTHERS: 'terceiros',
  FINANCIAL: 'financeira', DESTRUCTIVE: 'destrutiva', SENSITIVE: 'sensivel',
});
export const Decision = Object.freeze({ ALLOW: 'permitir', CONFIRM: 'confirmar', DENY: 'bloquear' });
export const State = Object.freeze({
  IDLE: 'Aguardando', LISTENING: 'Ouvindo', INTERPRETING: 'Interpretando', PLANNING: 'Planejando',
  EXECUTING: 'Executando', AWAITING_AUTH: 'Aguardando autorização', DONE: 'Concluído',
  ERROR: 'Erro', PAUSED: 'Pausado',
});

const ALWAYS_CONFIRM = new Set([Risk.OTHERS, Risk.FINANCIAL, Risk.DESTRUCTIVE, Risk.SENSITIVE]);
const DEFAULT_POLICY = {
  [Risk.SAFE]: Decision.ALLOW, [Risk.MODIFY]: Decision.CONFIRM, [Risk.OTHERS]: Decision.CONFIRM,
  [Risk.FINANCIAL]: Decision.CONFIRM, [Risk.DESTRUCTIVE]: Decision.CONFIRM, [Risk.SENSITIVE]: Decision.CONFIRM,
};
const VALID_DECISIONS = new Set(Object.values(Decision));
export const WAKE_REPLY = 'Tô ouvindo';
const CAPS = { messages: 200, actions: 300, history: 500 };
const MAX_TIMER_S = 6 * 3600;

// ---------------------------------------------------------------- texto
export const norm = (s) => String(s ?? '').normalize('NFKD').toLowerCase()
  .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s./:+@#_-]/g, ' ').replace(/\s+/g, ' ').trim();

const YES = new Set(['sim', 'pode', 'confirmo', 'confirma', 'claro', 'ok', 'vai', 'faz', 'pode fazer', 'positivo',
  'isso', 'manda ver', 'pode sim', 'autorizo']);
const NO = new Set(['nao', 'negativo', 'melhor nao', 'deixa', 'nao pode', 'nao quero', 'cancela', 'para']);
export const isYes = (t) => YES.has(norm(t));
export const isNo = (t) => NO.has(norm(t));

// ---------------------------------------------------------------- aplicativos (esquemas de URL do iOS)
// NÃO verificados em aparelho. Se o app não estiver instalado, o iOS não abre nada e não avisa.
export const APPS = {
  whatsapp: ['WhatsApp', 'whatsapp://'], zap: ['WhatsApp', 'whatsapp://'],
  spotify: ['Spotify', 'spotify://'], youtube: ['YouTube', 'youtube://'],
  instagram: ['Instagram', 'instagram://'], discord: ['Discord', 'discord://'],
  telegram: ['Telegram', 'tg://'], waze: ['Waze', 'waze://'],
  mapas: ['Mapas', 'maps://'], mapa: ['Mapas', 'maps://'], maps: ['Mapas', 'maps://'],
  musica: ['Música', 'music://'], 'apple music': ['Música', 'music://'],
  notas: ['Notas', 'mobilenotes://'], lembretes: ['Lembretes', 'x-apple-reminderkit://'],
  atalhos: ['Atalhos', 'shortcuts://'], email: ['E-mail', 'mailto:'], mail: ['E-mail', 'mailto:'],
  mensagens: ['Mensagens', 'sms:'],
};

// ---------------------------------------------------------------- ferramentas
const enc = encodeURIComponent;
const openFx = (url) => ({ type: 'open', url });
const cleanNumber = (n) => String(n).replace(/[^\d+]/g, '');

// Número sem código de país com 10 ou 11 dígitos é tratado como brasileiro (+55). A confirmação mostra o resultado.
export function normalizePhone(raw) {
  const plus = String(raw).trim().startsWith('+');
  const d = String(raw).replace(/\D/g, '');
  if (d.length < 8) return null;
  if (plus) return '+' + d;
  if (d.length === 10 || d.length === 11) return '+55' + d;
  return '+' + d;
}

export const TOOLS = {
  open_app: {
    risk: Risk.SAFE, leavesApp: true, params: { name: 'nome do app' },
    desc: 'Abre um app conhecido pelo esquema de URL',
    preview: (a) => `abrir o app ${a.name}`,
    run: (a) => {
      const hit = APPS[norm(a.name)];
      if (!hit) {
        return { ok: false, verified: false, message: `Não conheço o app '${a.name}' no iPhone. ` +
          'Crie um Atalho com esse nome e peça "roda o atalho ' + a.name + '", ou me diga qual app quer.' };
      }
      return { ok: true, verified: null, effect: openFx(hit[1]),
        message: `Pedi ao iPhone para abrir ${hit[0]}. Se o app não estiver instalado, nada acontece e eu não consigo saber.` };
    },
  },
  web_search: {
    risk: Risk.SAFE, leavesApp: true, params: { query: 'termos' }, desc: 'Pesquisa na web (DuckDuckGo)',
    preview: (a) => `pesquisar "${a.query}" na web`,
    run: (a) => ({ ok: true, verified: null, effect: openFx('https://duckduckgo.com/?q=' + enc(a.query)),
      message: `Abri a pesquisa por '${a.query}'.` }),
  },
  maps_search: {
    risk: Risk.SAFE, leavesApp: true, params: { query: 'lugar' }, desc: 'Procura um lugar no Apple Mapas',
    preview: (a) => `procurar "${a.query}" no Mapas`,
    run: (a) => ({ ok: true, verified: null, effect: openFx('https://maps.apple.com/?q=' + enc(a.query)),
      message: `Abri o Mapas procurando '${a.query}'.` }),
  },
  youtube_search: {
    risk: Risk.SAFE, leavesApp: true, params: { query: 'termos' }, desc: 'Pesquisa no YouTube',
    preview: (a) => `pesquisar "${a.query}" no YouTube`,
    run: (a) => ({ ok: true, verified: null, effect: openFx('https://m.youtube.com/results?search_query=' + enc(a.query)),
      message: `Abri a pesquisa '${a.query}' no YouTube.` }),
  },
  timer: {
    risk: Risk.SAFE, leavesApp: false, params: { seconds: 'duração', label: 'texto' },
    desc: 'Temporizador dentro do Digital (só toca com o app aberto)',
    preview: (a) => `iniciar um timer de ${a.label}`,
    run: (a) => {
      const s = Number(a.seconds);
      if (!(s >= 1 && s <= MAX_TIMER_S)) {
        return { ok: false, verified: false, message: 'Só consigo timers de 1 segundo a 6 horas.' };
      }
      return { ok: true, verified: true, effect: { type: 'timer', ms: s * 1000, label: a.label },
        message: `Timer de ${a.label} iniciado. Só avisa com o Digital aberto na tela: o iOS pausa apps em segundo plano.` };
    },
  },
  call: {
    risk: Risk.OTHERS, leavesApp: true, params: { number: 'telefone' }, desc: 'Abre a chamada (tel:)',
    preview: (a) => `ligar para ${a.number}`,
    run: (a) => ({ ok: true, verified: null, effect: openFx('tel:' + cleanNumber(a.number)),
      message: `Abri a ligação para ${a.number}; o iPhone ainda pede para você confirmar.` }),
  },
  send_message: {
    risk: Risk.OTHERS, leavesApp: true, params: { number: 'telefone', text: 'mensagem', channel: 'sms|whatsapp' },
    desc: 'Abre o rascunho de uma mensagem (você toca em enviar)',
    preview: (a) => `abrir um rascunho de ${a.channel === 'whatsapp' ? 'WhatsApp' : 'SMS'} para ${a.number}` +
      (a.text ? ` com o texto "${a.text}"` : ' sem texto'),
    run: (a) => {
      const url = a.channel === 'whatsapp'
        ? `https://wa.me/${a.number.replace(/\D/g, '')}` + (a.text ? '?text=' + enc(a.text) : '')
        : `sms:${a.number}` + (a.text ? '&body=' + enc(a.text) : '');
      return { ok: true, verified: null, effect: openFx(url),
        message: 'Abri o rascunho. Eu não envio: você precisa tocar em enviar.' };
    },
  },
  run_shortcut: {
    risk: Risk.MODIFY, leavesApp: true, params: { name: 'nome do Atalho' }, desc: 'Executa um Atalho do iOS pelo nome',
    preview: (a) => `executar o Atalho "${a.name}" (não sei o que ele faz)`,
    run: (a) => ({ ok: true, verified: null, effect: openFx('shortcuts://run-shortcut?name=' + enc(a.name)),
      message: `Pedi ao app Atalhos para executar "${a.name}". Não recebo o resultado dele.` }),
  },
};

// ---------------------------------------------------------------- intenções
const VERBS = 'abre|abrir|abra|pesquisa|pesquisar|busca|buscar|procura|procurar|liga|ligar|ligue|manda|mande|envia|enviar|' +
  'avisa|avisar|coloca|toca|tocar|roda|rodar|inicia|iniciar|executa|executar|timer|cronometro|temporizador|leva|navega|me avisa|me avise|me lembra';
const SPLIT = new RegExp(`\\s*[,;]\\s*|\\s+(?:e depois|depois|entao|então|e)\\s+(?=(?:${VERBS})\\b)`, 'i');
const WAKE_RE = /^(?:(?:ei|oi|ola|olá|e ai|e aí)\s+)?digital\b[\s,.:]*/i;

const stripWake = (raw) => raw.trim().replace(WAKE_RE, '').trim();
const clean = (n) => n.replace(/^(?:por favor|pode|consegue|voce pode|voce consegue|me ajuda a|vamos)\s+/, '')
  .replace(/\s+(?:por favor|ai)$/, '').trim();
const act = (tool, args) => ({ kind: 'actions', steps: [{ tool, args }] });
const chat = (reply) => ({ kind: 'chat', reply });
const clarify = (question) => ({ kind: 'clarify', question });
const unquote = (s) => s.trim().replace(/^["“'”]+|["“'”]+$/g, '').trim();

// A regra casa no texto normalizado (sem acento/símbolo); para a busca usamos o texto ORIGINAL do usuário
// (acentos e símbolos melhoram o resultado). Pega os últimos tokens do original que correspondem à consulta.
function rawQuery(rc, queryNormIn) {
  const queryNorm = queryNormIn.replace(/[.!?]+$/, ''); // pontuação final não faz parte do pedido
  const k = queryNorm.split(' ').filter(Boolean).length;
  const toks = rc.split(/\s+/).filter(Boolean);
  let words = 0; let i = toks.length;
  while (i > 0 && words < k) { i--; words += norm(toks[i]).split(' ').filter(Boolean).length; }
  const joined = toks.slice(i).join(' ').replace(/[.!?]+$/, '');
  return norm(joined) === queryNorm ? joined : queryNorm;
}
const dropArticle = (q) => q.replace(/^(?:o|a|os|as|ao|aos)\s+/, '');

function extractPhone(raw) {
  const m = raw.match(/(\+?\d[\d\s().-]{6,}\d)/);
  return m ? normalizePhone(m[1]) : null;
}

export function parseMeta(raw) {
  const rc = stripWake(raw);
  const t = clean(norm(rc));
  if (['cancela', 'cancelar', 'para', 'para tudo', 'pare', 'chega', 'deixa pra la', 'esquece isso', 'interrompe',
    'cancela tudo'].includes(t) || t.startsWith('cancela ')) return { kind: 'meta', meta: { cmd: 'cancel' } };
  if (/\b(?:app|aplicativo|item|numero|contato|atalho) errad[oa]\b/.test(t) || ['nao e esse', 'nao era esse', 'errado', 'esse nao'].includes(t)) {
    return { kind: 'meta', meta: { cmd: 'wrong_item' } };
  }
  let m = t.match(/\bmodo (muito participativo|participativo|equilibrado|discreto)\b/);
  if (m) return { kind: 'meta', meta: { cmd: 'set_mode', mode: m[1].includes('participativo') ? 'participativo' : m[1] } };
  if (/^(?:o que voce (?:lembra|sabe sobre mim)|mostra (?:minha )?memoria|lista (?:minha )?memoria)$/.test(t)) {
    return { kind: 'meta', meta: { cmd: 'list' } };
  }
  m = rc.match(/^quando eu (?:disser|falar|pedir) (.+?)[,:]? (?:faz|fa[cç]a|execute|executa) (.+)$/i);
  if (m) return { kind: 'meta', meta: { cmd: 'teach', trigger: unquote(m[1]), command: m[2] } };
  m = t.match(/^(?:aprende|aprenda|salva|salve|guarda|guarde) (?:essa|esta|a) rotina(?: como (.+))?$/);
  if (m) return { kind: 'meta', meta: { cmd: 'save_last', name: unquote(m[1] || '') } };
  m = t.match(/^quando eu (?:disser|falar) (.+?) (?:eu quero dizer|significa|quer dizer) (.+)$/);
  if (m) return { kind: 'meta', meta: { cmd: 'alias', phrase: unquote(m[1]), target: unquote(m[2]) } };
  m = t.match(/^(?:lembra|lembre|guarda|anota|memoriza)(?: de)?(?: que)? (.+)$/);
  if (m && !/\b(?:timer|temporizador|\d+\s*(?:min|minutos?|horas?|segundos?))\b/.test(m[1])) {
    return { kind: 'meta', meta: { cmd: 'remember', text: rawQuery(rc, m[1]) } }; // texto original: acentos e maiúsculas
  }
  m = t.match(/^(?:esquece|esqueca|apaga da memoria|remove da memoria)(?: que| sobre)? (.+)$/);
  if (m && !['isso', 'tudo'].includes(m[1])) return { kind: 'meta', meta: { cmd: 'forget', text: m[1] } };
  if (['ajuda', 'o que voce faz', 'o que voce sabe fazer', 'help'].includes(t)) return { kind: 'meta', meta: { cmd: 'help' } };
  return null;
}

function ruleOne(raw, hooks) {
  const rc = stripWake(raw);
  const f = clean(norm(rc));
  if (!f) return null;

  // timer
  let m = f.match(/\b(?:timer|temporizador|cronometro|alarme|avisa|avise|lembra|chama)\b[^\d]*(\d+(?:[.,]\d+)?)\s*(segundos?|seg|minutos?|min|horas?|h)\b/);
  if (m) {
    const n = Number(m[1].replace(',', '.'));
    const mult = m[2].startsWith('s') ? 1 : m[2].startsWith('m') ? 60 : 3600;
    const unit = mult === 1 ? 'segundo(s)' : mult === 60 ? 'minuto(s)' : 'hora(s)';
    return act('timer', { seconds: Math.round(n * mult), label: `${m[1]} ${unit}` });
  }
  if (/\balarme\b/.test(f)) {
    return chat('Não consigo criar alarmes no relógio do iPhone. Posso fazer um timer ("timer de 10 minutos") ou rodar um Atalho seu que crie o alarme.');
  }

  // ligar
  m = f.match(/^(?:liga|ligar|ligue|telefona|telefonar)\b(.*)$/);
  if (m) {
    const num = extractPhone(rc);
    if (num) return act('call', { number: num });
    if (/^\s*(?:para|pra|pro)\b/.test(m[1])) return clarify('Não tenho acesso aos seus contatos. Qual o número (com DDD)?');
  }

  // mensagem
  if (/\b(?:manda|mande|envia|enviar|escreve|escrever|avisa|avisar)\b/.test(f) && /\b(?:whatsapp|zap|sms|mensagem|texto)\b/.test(f)) {
    const num = extractPhone(rc);
    if (!num) return clarify('Para qual número (com DDD)? Não tenho acesso aos seus contatos.');
    const b = rc.match(/(?:dizendo|falando|escrevendo|com o texto|com a mensagem|que diz|:)\s*(.+)$/i);
    return act('send_message', { number: num, text: b ? unquote(b[1]) : '', channel: /\b(?:whatsapp|zap)\b/.test(f) ? 'whatsapp' : 'sms' });
  }
  if (/^(?:avisa|avisar|avise)\b.*\bque\b/.test(f)) {
    return chat('Ainda não tenho acesso aos seus contatos nem a grupos. Diga o número (com DDD) e o canal, ' +
      'por exemplo "manda um whatsapp para 67 99999-0000 dizendo que já vou", e eu abro o rascunho para você enviar.');
  }

  // atalhos
  m = rc.match(/^(?:roda|rodar|executa|executar|inicia|iniciar|dispara|disparar|ativa|ativar)\s+(?:o\s+|a\s+)?(?:atalho|shortcut)(?:\s+(?:chamado|de|do|da))?\s+(.+)$/i)
    || rc.match(/^(?:atalho|shortcut)\s+(.+)$/i);
  if (m) return act('run_shortcut', { name: unquote(m[1]) });

  // mapas
  m = f.match(/^(?:me )?(?:leva|levar|navega|navegar)(?: ate| para| pra| pro| ao| a| na| no)? (.+)$/)
    || f.match(/^(?:rota|como chegar|como chego|mapa|onde fica|procura no mapa|mostra no mapa|pesquisa no mapa)(?: de| do| da| para| pra| pro| em| ate| no| na)? (.+)$/);
  if (m) { const q = dropArticle(m[1]); return act('maps_search', { query: rawQuery(rc, q) }); }

  // youtube
  m = f.match(/^(?:procura|pesquisa|busca|buscar|pesquisar|procurar)(?: no| na)? youtube(?: por| sobre)? (.+)$/)
    || f.match(/^(?:toca|coloca|poe|bota|tocar) (.+?) no youtube$/);
  if (m) return act('youtube_search', { query: m[1] });

  // música e mídia: o iOS não deixa um PWA controlar isso
  if (/\b(?:coloca|bota|poe|toca|tocar)\b.*\b(?:musica|som|playlist)\b/.test(f) || /\b(?:proxima musica|pula a musica|pausa a musica|pausar a musica|volume)\b/.test(f)) {
    return chat('No iPhone eu não consigo controlar música nem volume. Posso abrir o Spotify ("abre o spotify") ' +
      'ou rodar um Atalho seu que toque algo ("roda o atalho Música").');
  }

  // pesquisa na web
  m = f.match(/^(?:pesquisa|pesquisar|busca|buscar|googla)(?: na internet| na web| no google| online)?(?: por| sobre)? (.+)$/)
    || f.match(/^(?:procura|procurar)(?: na internet| na web| no google| online)(?: por| sobre)? (.+)$/);
  if (m) {
    if (/\b(?:esse|este|essa|isso)\b.*\b(?:assunto|tema|topico)\b|^isso$/.test(m[1])) return clarify('Qual assunto você quer que eu pesquise?');
    return act('web_search', { query: rawQuery(rc, m[1]) });
  }

  // abrir app
  m = f.match(/^(?:abre|abrir|abra|inicia|iniciar|entra no|entra na|vai para o|vai pra)\s+(.+)$/);
  if (m) {
    const stripped = m[1].replace(/^(?:(?:o|a|meu|minha|app|aplicativo|do|da)\s+)+/, '').trim();
    // apelido aprendido vale mesmo com "meu/minha" ("meu som"); depois tenta o nome sem artigos
    const name = hooks.aliasLookup?.(m[1]) ?? hooks.aliasLookup?.(stripped) ?? stripped;
    return act('open_app', { name });
  }
  return null;
}

export function parseIntent(rawText, hooks = {}) {
  const raw = String(rawText ?? '').trim();
  const n = norm(raw);
  const cleaned = clean(norm(stripWake(raw)));
  if (!cleaned) return WAKE_RE.test(raw) ? { kind: 'wake' } : { kind: 'unknown', reply: 'Não ouvi nada.' };
  const meta = parseMeta(raw);
  if (meta) return meta;
  const proc = hooks.procedureLookup?.(cleaned);
  if (proc) return { kind: 'actions', steps: proc.map((s) => ({ tool: s.tool, args: s.args })), source: 'rotina aprendida' };
  const parts = stripWake(raw).split(SPLIT).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1) {
    const plans = parts.map((p) => ruleOne(p, hooks));
    if (plans.every((p) => p && p.kind === 'actions')) return { kind: 'actions', steps: plans.flatMap((p) => p.steps) };
  }
  const plan = ruleOne(raw, hooks);
  if (plan) return plan;
  return { kind: 'unknown', reply: 'Ainda não sei fazer isso. Se quiser, me ensine: diga "quando eu disser <frase>, faz <comando>", ou reformule o pedido.' };
}

// ---------------------------------------------------------------- banco local
const emptyDb = () => ({
  v: 1, nextId: 1, facts: [], aliases: [], procedures: [], history: [], actions: [], messages: [],
  settings: { mode: 'equilibrado', speak: true, policy: { ...DEFAULT_POLICY }, toolOverrides: {} },
});

function normalizeDb(raw) {
  const d = emptyDb();
  if (!raw || typeof raw !== 'object') return d;
  for (const k of ['facts', 'aliases', 'procedures', 'history', 'actions', 'messages']) if (Array.isArray(raw[k])) d[k] = raw[k];
  const s = raw.settings || {};
  if (typeof s.mode === 'string') d.settings.mode = s.mode;
  if (typeof s.speak === 'boolean') d.settings.speak = s.speak;
  for (const r of Object.values(Risk)) if (VALID_DECISIONS.has(s.policy?.[r])) d.settings.policy[r] = s.policy[r];
  for (const r of ALWAYS_CONFIRM) if (d.settings.policy[r] === Decision.ALLOW) d.settings.policy[r] = Decision.CONFIRM;
  if (s.toolOverrides && typeof s.toolOverrides === 'object') {
    for (const [k, v] of Object.entries(s.toolOverrides)) if (k in TOOLS && VALID_DECISIONS.has(v)) d.settings.toolOverrides[k] = v;
  }
  d.nextId = Math.max(Number(raw.nextId) || 1, 1 + Math.max(0, ...d.facts.map((f) => Number(f.id) || 0)));
  return d;
}

const cap = (arr, n) => { if (arr.length > n) arr.splice(0, arr.length - n); };

export const canonical = (v) => {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
};
export async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const HELP_TEXT = 'Hoje eu sei: abrir apps conhecidos, pesquisar na web, no YouTube e no Mapas, fazer timers (com o app aberto), ' +
  'abrir ligação e rascunho de SMS/WhatsApp (você confirma e envia), rodar Atalhos do iOS, lembrar e esquecer coisas e aprender ' +
  'rotinas ("quando eu disser X, faz Y"). Não controlo música, volume, arquivos nem outros apps; no iPhone só abro um app por vez.';

// ---------------------------------------------------------------- núcleo
export class Digital {
  constructor({ store, env = {} }) {
    this.store = store;
    this.env = env;
    this.db = normalizeDb(store.load());
    this.state = State.IDLE;
    this.pending = null;
    this.lastStep = null;
    this.lastPlan = [];
    this.timers = new Map();
    this.listeners = [];
  }

  on(fn) { this.listeners.push(fn); }
  emit(topic, payload) { for (const fn of this.listeners) { try { fn(topic, payload); } catch { /* assinante com defeito não derruba o núcleo */ } } }
  persist() { try { this.store.save(this.db); } catch (e) { this.emit('storage-error', String(e)); } }
  setState(s, detail = '') { this.state = s; this.emit('state', { state: s, detail }); }
  settle() { if ([State.DONE, State.ERROR, State.LISTENING].includes(this.state)) this.setState(State.IDLE); }
  now() { return this.env.now ? this.env.now() : Date.now(); }

  addMessage(role, text) { this.db.messages.push({ ts: this.now(), role, text }); cap(this.db.messages, CAPS.messages); this.persist(); }
  say(text) { this.addMessage('digital', text); this.emit('message', { role: 'digital', text }); return text; }
  logHistory(kind, text) { this.db.history.push({ id: this.db.nextId++, ts: this.now(), kind, text }); cap(this.db.history, CAPS.history); this.persist(); }
  logAction(tool, args, risk, status, detail = '') {
    this.db.actions.push({ ts: this.now(), tool, args, risk, status, detail }); cap(this.db.actions, CAPS.actions); this.persist();
  }

  // ---- permissões
  decide(toolName) {
    const tool = TOOLS[toolName];
    const o = this.db.settings.toolOverrides[toolName];
    const d = o ?? this.db.settings.policy[tool.risk] ?? Decision.CONFIRM;
    return (d === Decision.ALLOW && ALWAYS_CONFIRM.has(tool.risk)) ? Decision.CONFIRM : d;
  }
  setPolicy(risk, decision) {
    if (!Object.values(Risk).includes(risk) || !VALID_DECISIONS.has(decision)) throw new Error('valor inválido');
    if (decision === Decision.ALLOW && ALWAYS_CONFIRM.has(risk)) throw new Error(`riscos do tipo '${risk}' sempre exigem confirmação`);
    this.db.settings.policy[risk] = decision; this.persist();
  }
  setToolOverride(tool, decision) {
    if (!(tool in TOOLS)) throw new Error('ferramenta desconhecida');
    if (decision == null) delete this.db.settings.toolOverrides[tool]; else this.db.settings.toolOverrides[tool] = decision;
    this.persist();
  }
  setMode(mode) { this.db.settings.mode = mode; this.persist(); }
  setSpeak(on) { this.db.settings.speak = !!on; this.persist(); }

  // ---- memória
  remember(key, value, kind = 'nota') {
    const k = norm(key);
    const ex = this.db.facts.find((f) => f.key === k && f.kind === kind);
    if (ex) { ex.value = value; ex.ts = this.now(); this.persist(); return ex.id; }
    const id = this.db.nextId++;
    this.db.facts.push({ id, ts: this.now(), kind, key: k, value }); this.persist(); return id;
  }
  recall(query, limit = 5) {
    const terms = norm(query).split(' ').filter((x) => x.length > 2);
    if (!terms.length) return [];
    return this.db.facts.filter((f) => { const hay = norm(f.key + ' ' + f.value); return terms.some((x) => hay.includes(x)); })
      .sort((a, b) => b.ts - a.ts).slice(0, limit);
  }
  listFacts() { return [...this.db.facts]; }
  forget(id) { const n = this.db.facts.length; this.db.facts = this.db.facts.filter((f) => f.id !== id); this.persist(); return this.db.facts.length < n; }
  editFact(id, value) { const f = this.db.facts.find((x) => x.id === id); if (!f) return false; f.value = value; f.ts = this.now(); this.persist(); return true; }
  saveProcedure(name, trigger, steps) {
    const n = norm(name);
    this.db.procedures = this.db.procedures.filter((p) => p.name !== n);
    this.db.procedures.push({ name: n, trigger: norm(trigger), steps }); this.persist();
  }
  deleteProcedure(name) { const n = this.db.procedures.length; this.db.procedures = this.db.procedures.filter((p) => p.name !== norm(name)); this.persist(); return this.db.procedures.length < n; }
  saveAlias(phrase, target) {
    const p = norm(phrase);
    this.db.aliases = this.db.aliases.filter((a) => a.phrase !== p);
    this.db.aliases.push({ phrase: p, target: norm(target) }); this.persist();
  }
  getAlias(phrase) { return this.db.aliases.find((a) => a.phrase === norm(phrase))?.target ?? null; }
  deleteAlias(phrase) { const n = this.db.aliases.length; this.db.aliases = this.db.aliases.filter((a) => a.phrase !== norm(phrase)); this.persist(); return this.db.aliases.length < n; }
  clear(table) {
    if (!['messages', 'history', 'actions'].includes(table)) throw new Error('tabela desconhecida');
    const n = this.db[table].length; this.db[table] = []; this.persist(); return n;
  }

  // ---- controle
  cancel() {
    this.pending = null;
    for (const id of this.timers.keys()) this.env.clearTimer?.(id);
    this.timers.clear();
  }
  pause(paused) { this.setState(paused ? State.PAUSED : State.IDLE); }

  // ---- entrada
  handle(text) {
    const t = String(text ?? '').trim();
    if (!t) return '';
    if (this.state === State.PAUSED) return this.say('Estou pausado. Retome para eu voltar a agir.');
    this.addMessage('user', t);
    this.emit('message', { role: 'user', text: t });
    try {
      return this._handle(t);
    } catch (e) {
      this.logHistory('erro', `${e?.name}: ${e?.message} | entrada: ${t}`);
      this.setState(State.ERROR, String(e?.message));
      return this.say(`Tive um erro interno (${e?.name}). Registrei no histórico; nada foi concluído.`);
    } finally {
      if ([State.INTERPRETING, State.PLANNING, State.EXECUTING].includes(this.state)) this.setState(State.IDLE);
    }
  }

  _hooks() {
    return {
      aliasLookup: (p) => this.getAlias(p),
      procedureLookup: (t) => {
        const p = this.db.procedures.find((x) => x.trigger === t);
        return p && p.steps.every((s) => s.tool in TOOLS) ? p.steps : null;
      },
    };
  }

  _handle(text) {
    if (this.pending) return this._handlePending(text);
    this.setState(State.INTERPRETING);
    const plan = parseIntent(text, this._hooks());
    if (plan.kind === 'wake') { this.emit('wake'); return this.say(WAKE_REPLY); }
    if (plan.kind === 'meta') return this._meta(plan.meta);
    if (plan.kind === 'unknown') this.logHistory('nao_entendi', text);
    if (['clarify', 'unknown', 'chat'].includes(plan.kind)) return this.say(plan.question || plan.reply);
    return this._runPlan(plan.steps, plan.note || '');
  }

  _handlePending(text) {
    const p = this.pending;
    if (isYes(text)) { this.pending = null; return this._runSteps(p.steps, p.index, true, p.note); }
    if (isNo(text)) {
      this.pending = null;
      const s = p.steps[p.index];
      this.logAction(s.tool, s.args, TOOLS[s.tool].risk, 'recusada');
      this.setState(State.IDLE);
      return this.say('Tudo bem, não fiz nada.');
    }
    return this.say(`${p.prompt} (responda sim ou não)`);
  }

  _runPlan(stepsIn, note) {
    this.setState(State.PLANNING, `${stepsIn.length} passo(s)`);
    for (const s of stepsIn) if (!(s.tool in TOOLS)) return this.say(`Plano inválido: a ferramenta '${s.tool}' não existe.`);
    let steps = [...stepsIn];
    const leaving = steps.filter((s) => TOOLS[s.tool].leavesApp);
    if (leaving.length > 1) {
      this.logHistory('limite_ios', `plano recusado: ${leaving.length} passos que saem do app`);
      return this.say('No iPhone eu só consigo abrir um app por vez: depois do primeiro, o iOS me suspende e os próximos passos não rodam. ' +
        'Nada foi feito. Crie um Atalho com essa sequência e peça "roda o atalho <nome>", ou peça um passo de cada vez.');
    }
    if (leaving.length === 1 && TOOLS[steps[steps.length - 1].tool] !== TOOLS[leaving[0].tool]) {
      steps = [...steps.filter((s) => !TOOLS[s.tool].leavesApp), leaving[0]];
      note = (note + ' Deixei por último o passo que abre outro app, porque depois dele o Digital fica em segundo plano.').trim();
    }
    this.lastPlan = steps;
    return this._runSteps(steps, 0, false, note);
  }

  _runSteps(steps, start, confirmed, note = '') {
    const results = [];
    for (let i = start; i < steps.length; i++) {
      const step = steps[i];
      const tool = TOOLS[step.tool];
      const decision = confirmed ? Decision.ALLOW : this.decide(step.tool);
      confirmed = false;
      if (decision === Decision.DENY) {
        this.logAction(step.tool, step.args, tool.risk, 'bloqueada');
        return this.say(`Essa ação (${tool.preview(step.args)}) está bloqueada nas suas permissões.`);
      }
      if (decision === Decision.CONFIRM) {
        const prompt = `Posso ${tool.preview(step.args)}? Risco: ${tool.risk}.`;
        this.pending = { kind: 'confirm', steps, index: i, prompt, note };
        this.setState(State.AWAITING_AUTH, prompt);
        return this.say(prompt);
      }
      this.setState(State.EXECUTING, step.tool);
      let res;
      try { res = tool.run(step.args); } catch (e) { res = { ok: false, verified: false, message: `A ferramenta '${step.tool}' falhou: ${e.message}` }; }
      // registra e salva ANTES do efeito: abrir outro app pode descarregar esta página
      this.logAction(step.tool, step.args, tool.risk, res.ok ? (res.verified === null ? 'ok (não verificável)' : 'ok') : 'falhou', res.message);
      if (res.ok && res.effect) {
        try { this._applyEffect(res.effect); } catch (e) {
          res = { ok: false, verified: false, message: `Não consegui executar (${e.message}).` };
          this.logHistory('erro', `${step.tool}: efeito falhou: ${e.message}`);
        }
      }
      this.lastStep = step;
      if (!res.ok) {
        this.setState(State.ERROR, res.message);
        return this.say(res.message + (results.length ? ` Já feito: ${results.join(' ')}` : ''));
      }
      results.push(res.message);
    }
    this.setState(State.DONE);
    return this.say(results.join(' ') + (note ? ` Obs.: ${note}` : '') || 'Pronto.');
  }

  _applyEffect(fx) {
    if (fx.type === 'open') {
      if (!this.env.openUrl) throw new Error('abrir URLs indisponível neste ambiente');
      this.env.openUrl(fx.url);
    } else if (fx.type === 'timer') {
      if (!this.env.setTimer) throw new Error('timers indisponíveis neste ambiente');
      const id = this.env.setTimer(fx.ms, () => { this.timers.delete(id); this.say(`O timer de ${fx.label} terminou.`); this.emit('alert', fx.label); });
      this.timers.set(id, fx.label);
    }
  }

  _meta(m) {
    switch (m.cmd) {
      case 'cancel': this.cancel(); return this.say('Cancelado.');
      case 'help': return this.say(HELP_TEXT);
      case 'set_mode': this.setMode(m.mode); return this.say(`Modo de iniciativa: ${m.mode}. (Por enquanto o modo é só registrado: o Digital mini ainda não toma iniciativa.)`);
      case 'wrong_item': {
        if (!this.lastStep) return this.say('Não tenho nada recente para corrigir.');
        this.logHistory('correcao', `item errado após ${this.lastStep.tool} ${JSON.stringify(this.lastStep.args)}`);
        this.lastStep = null;
        return this.say('Desculpe. O que você queria exatamente?');
      }
      case 'remember': this.remember(m.text.split(' ').slice(0, 6).join(' '), m.text, 'nota'); return this.say('Anotado. Você pode ver, editar ou apagar isso na aba Memória.');
      case 'forget': {
        const hits = this.recall(m.text);
        if (!hits.length) return this.say('Não achei nada na memória sobre isso.');
        const n = Math.min(hits.length, 3);
        hits.slice(0, n).forEach((h) => this.forget(h.id));
        return this.say(`Apaguei ${n} item(ns) da memória sobre '${m.text}'.`);
      }
      case 'list': {
        const fs = this.listFacts();
        return this.say(fs.length ? `Tenho ${fs.length} item(ns): ` + fs.slice(-8).map((f) => f.value).join('; ') + '.' : 'Ainda não guardei nada sobre você.');
      }
      case 'teach': {
        const sub = parseIntent(m.command, this._hooks());
        if (sub.kind !== 'actions') return this.say('Não consegui entender o comando dessa rotina. Pode reformular?');
        const leaving = sub.steps.filter((s) => TOOLS[s.tool].leavesApp).length;
        if (leaving > 1) return this.say('Essa rotina abriria mais de um app, e o iPhone não deixa. Não guardei.');
        const trig = norm(m.trigger);
        this.saveProcedure(trig, trig, sub.steps.map((s) => ({ tool: s.tool, args: s.args })));
        return this.say(`Aprendi: quando você disser '${m.trigger}', eu executo '${m.command}'. As permissões continuam valendo a cada execução.`);
      }
      case 'save_last': {
        if (!this.lastPlan.length) return this.say('Ainda não executei nada que eu possa guardar como rotina.');
        const name = m.name || 'rotina';
        this.saveProcedure(name, name, this.lastPlan.map((s) => ({ tool: s.tool, args: s.args })));
        return this.say(`Guardei a última sequência como '${name}'. Diga "${name}" para repetir.`);
      }
      case 'alias': this.saveAlias(m.phrase, m.target); return this.say(`Entendido: '${m.phrase}' passa a significar '${m.target}'.`);
      default: return this.say('Comando interno não reconhecido.');
    }
  }

  // ---- continuidade (formato próprio do mini; NÃO é o pacote do Digital de desktop)
  async exportPackage() {
    const pkg = {
      formato: 'digital-mini/1', gerado_em: new Date(this.now()).toISOString(), versao_app: VERSION,
      identidade: { nome: 'Digital', palavra_de_ativacao: 'Digital', resposta_de_ativacao: WAKE_REPLY, idioma: 'pt-BR' },
      preferencias: { modo_iniciativa: this.db.settings.mode, politica_permissoes: this.db.settings.policy },
      conhecimentos: { fatos: this.db.facts, rotinas: this.db.procedures, associacoes: this.db.aliases },
      historico_evolucao: this.db.history,
      limitacoes_conhecidas: [
        'Não controla música, volume, arquivos nem outros apps; só abre um app por vez.',
        'Voz depende do reconhecimento do Safari (push-to-talk); sem palavra de ativação contínua no iOS.',
        'Timers só avisam com o app aberto.',
        'Sem sincronização automática com o Digital de desktop.',
      ],
    };
    pkg.checksum_sha256 = await sha256Hex(canonical(pkg));
    return pkg;
  }

  // Aditivo: nunca apaga o que existe e NUNCA importa política de permissões (um arquivo não pode afrouxar a segurança).
  async importPackage(input) {
    const pkg = typeof input === 'string' ? JSON.parse(input) : { ...input };
    if (pkg.formato !== 'digital-mini/1') throw new Error('Formato de pacote desconhecido.');
    const claimed = pkg.checksum_sha256; delete pkg.checksum_sha256;
    if (claimed !== await sha256Hex(canonical(pkg))) throw new Error('Checksum não confere: o pacote foi alterado ou está corrompido.');
    const n = { fatos: 0, rotinas: 0, associacoes: 0 };
    for (const f of pkg.conhecimentos?.fatos ?? []) { if (typeof f.value === 'string') { this.remember(f.key ?? f.value, f.value, f.kind ?? 'nota'); n.fatos++; } }
    for (const r of pkg.conhecimentos?.rotinas ?? []) {
      if (Array.isArray(r.steps) && r.steps.every((s) => s.tool in TOOLS)) { this.saveProcedure(r.name, r.trigger, r.steps); n.rotinas++; }
    }
    for (const a of pkg.conhecimentos?.associacoes ?? []) { if (a.phrase && a.target) { this.saveAlias(a.phrase, a.target); n.associacoes++; } }
    this.logHistory('importacao', `pacote importado: ${JSON.stringify(n)}`);
    return n;
  }
}
