// Interface do Digital mini. Toda ação passa pelo núcleo (core.js); aqui só há estado, listas e voz.
// Textos do usuário entram sempre via textContent (nunca innerHTML).
import { Digital, State, Risk, Decision, VERSION } from './core.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const TEST = params.get('test') === '1'; // modo de teste: URLs são registradas em window.__opened, não abertas

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else n.setAttribute(k, v); }
  for (const k of kids) n.append(k);
  return n;
}
const fmt = (ts) => new Date(ts).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });

// ---------------------------------------------------------------- armazenamento
function makeStore() {
  const KEY = 'digital-mini/db/v1';
  let mem = null; let persistent = true;
  try { localStorage.setItem('__t', '1'); localStorage.removeItem('__t'); } catch { persistent = false; }
  return {
    persistent,
    load() { try { if (persistent) { const r = localStorage.getItem(KEY); return r ? JSON.parse(r) : null; } } catch { /* dado corrompido: começa vazio */ } return mem; },
    save(d) { mem = d; if (persistent) localStorage.setItem(KEY, JSON.stringify(d)); },
  };
}
const store = makeStore();

// ---------------------------------------------------------------- ambiente
const opened = (window.__opened = []);
const env = {
  now: () => Date.now(),
  openUrl: (url) => {
    if (TEST) { opened.push(url); return; }
    if (/^https?:/.test(url)) { const w = window.open(url, '_blank', 'noopener'); if (!w) location.href = url; } else location.href = url;
  },
  setTimer: (ms, cb) => setTimeout(cb, ms),
  clearTimer: (id) => clearTimeout(id),
};
const core = new Digital({ store, env });

// ---------------------------------------------------------------- avisos
function notice(text) { const n = $('notice'); n.textContent = text; n.hidden = !text; }
const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
if (!store.persistent) notice('Armazenamento indisponível neste modo do navegador: nada será salvo.');
else if (!standalone) notice('Para manter seus dados e usar offline, instale: Compartilhar → Adicionar à Tela de Início.');
core.on((t, p) => { if (t === 'storage-error') notice('Não consegui salvar (armazenamento cheio ou bloqueado). Exporte um backup.'); });

// ---------------------------------------------------------------- estado
let settleTimer = null;
core.on((topic, p) => {
  if (topic === 'state') {
    $('dot').dataset.state = p.state;
    $('stateLabel').textContent = p.state;
    $('stateDetail').textContent = p.detail || '';
    $('pauseBtn').textContent = p.state === State.PAUSED ? 'Retomar' : 'Pausar';
    $('confirmBar').hidden = !(p.state === State.AWAITING_AUTH && core.pending?.kind === 'confirm');
    clearTimeout(settleTimer);
    if (p.state === State.DONE || p.state === State.ERROR) settleTimer = setTimeout(() => core.settle(), 2500);
  } else if (topic === 'message') {
    appendMessage(p.role, p.text);
    if (p.role === 'digital') maybeSpeak(p.text);
  } else if (topic === 'alert') {
    if (navigator.vibrate) navigator.vibrate(300);
  }
});

function appendMessage(role, text) {
  $('empty')?.remove();
  const box = $('log');
  box.append(el('div', { class: `msg ${role}` }, text));
  const panel = box.closest('section'); panel.scrollTop = panel.scrollHeight;
}
for (const m of core.db.messages.slice(-30)) appendMessage(m.role, m.text);

// ---------------------------------------------------------------- envio por texto
let voiceTurn = false;
function send(text) {
  const t = text.trim();
  if (!t) return;
  $('input').value = '';
  core.handle(t);
}
$('compose').addEventListener('submit', (e) => { e.preventDefault(); voiceTurn = false; send($('input').value); });
$('yesBtn').addEventListener('click', () => { voiceTurn = false; core.handle('sim'); });
$('noBtn').addEventListener('click', () => { voiceTurn = false; core.handle('não'); });
$('pauseBtn').addEventListener('click', () => core.pause(core.state !== State.PAUSED));
$('stopBtn').addEventListener('click', () => {
  try { recognition?.abort(); window.speechSynthesis?.cancel(); } catch { /* ignora */ }
  core.cancel(); core.say('Parei tudo.'); $('confirmBar').hidden = true;
});

// Texto vindo de um link (?q=): NUNCA executa sozinho. Só preenche o campo; você confere e toca em Enviar.
const q = params.get('q');
if (q) {
  $('input').value = q.slice(0, 500);
  notice('Texto recebido por link ou Atalho. Confira e toque em Enviar: eu não executo nada sozinho.');
  history.replaceState(null, '', location.pathname + (TEST ? '?test=1' : ''));
}

// ---------------------------------------------------------------- voz (toque para falar)
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null; let wakePending = false;
const micBtn = $('micBtn');
if (!SR) { micBtn.disabled = true; }

function voiceConsent() {
  try { if (localStorage.getItem('digital-mini/voice-ok') === '1') return true; } catch { /* sem armazenamento */ }
  const ok = confirm('Para transcrever sua fala, o Safari usa o reconhecimento de fala da Apple. O áudio pode ser enviado aos servidores da Apple. Continuar?');
  if (ok) { try { localStorage.setItem('digital-mini/voice-ok', '1'); } catch { /* ignora */ } }
  return ok;
}
function listen() {
  if (!SR || recognition) return;
  if (!voiceConsent()) return;
  const r = new SR();
  r.lang = 'pt-BR'; r.interimResults = false; r.continuous = false; r.maxAlternatives = 1;
  r.onstart = () => { micBtn.classList.add('on'); core.setState(State.LISTENING); };
  r.onresult = (e) => { const text = e.results[0]?.[0]?.transcript ?? ''; voiceTurn = true; send(text); };
  r.onerror = (e) => { notice(`Voz: ${e.error === 'not-allowed' ? 'permissão do microfone negada' : e.error}.`); };
  r.onend = () => {
    recognition = null; micBtn.classList.remove('on'); core.settle();
    if (wakePending) { wakePending = false; try { listen(); } catch { /* o iOS pode exigir novo toque */ } }
  };
  recognition = r;
  try { r.start(); } catch { recognition = null; }
}
micBtn.addEventListener('click', () => { if (recognition) recognition.stop(); else listen(); });
core.on((t) => { if (t === 'wake') wakePending = true; });

function maybeSpeak(text) {
  if (!voiceTurn || !core.db.settings.speak || !window.speechSynthesis || TEST) return;
  try {
    const u = new SpeechSynthesisUtterance(text); u.lang = 'pt-BR';
    const v = speechSynthesis.getVoices().find((x) => x.lang?.toLowerCase().startsWith('pt-br'));
    if (v) u.voice = v;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  } catch { /* sem síntese de voz */ }
}

// ---------------------------------------------------------------- abas
function showTab(name) {
  for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.dataset.panel !== name;
  if (name === 'memory') renderMemory();
  if (name === 'perms') renderPerms();
}
for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));

// ---------------------------------------------------------------- memória
function row(text, when, ...buttons) {
  return el('li', {}, el('span', {}, text), when ? el('span', { class: 'when' }, when) : '', ...buttons);
}
function renderMemory() {
  const facts = $('factList'); facts.replaceChildren();
  const fs = core.listFacts();
  if (!fs.length) facts.append(row('Nada guardado ainda. Diga “lembra que …”.'));
  for (const f of fs) {
    const edit = el('button', { class: 'small', type: 'button' }, 'Editar');
    edit.addEventListener('click', () => { const v = prompt('Editar', f.value); if (v != null && v.trim()) { core.editFact(f.id, v.trim()); renderMemory(); } });
    const del = el('button', { class: 'small danger', type: 'button' }, 'Apagar');
    del.addEventListener('click', () => { if (confirm('Apagar este item da memória?')) { core.forget(f.id); renderMemory(); } });
    facts.append(row(f.value, '', edit, del));
  }
  const learned = $('learnedList'); learned.replaceChildren();
  const mk = (label, onDelete) => { const b = el('button', { class: 'small danger', type: 'button' }, 'Remover'); b.addEventListener('click', () => { onDelete(); renderMemory(); }); return b; };
  for (const p of core.db.procedures) learned.append(row(`rotina “${p.trigger}” → ${p.steps.map((s) => s.tool).join(' + ')}`, '', mk('', () => core.deleteProcedure(p.name))));
  for (const a of core.db.aliases) learned.append(row(`“${a.phrase}” = ${a.target}`, '', mk('', () => core.deleteAlias(a.phrase))));
  if (!learned.children.length) learned.append(row('Nada aprendido. Diga “quando eu disser X, faz Y”.'));
  const acts = $('actionList'); acts.replaceChildren();
  for (const a of core.db.actions.slice(-30).reverse()) acts.append(row(`${a.tool}: ${a.status}`, fmt(a.ts)));
  if (!acts.children.length) acts.append(row('Nenhuma ação ainda.'));
}

async function exportData() {
  const pkg = await core.exportPackage();
  const name = `digital_mini_${new Date().toISOString().slice(0, 10)}.json`;
  const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
}
$('exportBtn').addEventListener('click', () => { exportData().catch((e) => notice(`Não consegui exportar: ${e.message}`)); });
$('importFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { const n = await core.importPackage(await f.text()); notice(`Importado (aditivo): ${n.fatos} fatos, ${n.rotinas} rotinas, ${n.associacoes} apelidos.`); renderMemory(); }
  catch (err) { notice(`Importação recusada: ${err.message}`); }
});
$('clearMsgs').addEventListener('click', () => {
  if (confirm('Apagar todo o histórico de conversas? Não dá para desfazer.')) { core.clear('messages'); $('log').replaceChildren(el('p', { id: 'empty', class: 'muted center' }, 'Conversas apagadas.')); }
});

// ---------------------------------------------------------------- permissões
const ALWAYS = new Set([Risk.OTHERS, Risk.FINANCIAL, Risk.DESTRUCTIVE, Risk.SENSITIVE]);
function renderPerms() {
  const box = $('permList'); box.replaceChildren();
  for (const risk of Object.values(Risk)) {
    const sel = el('select', { 'data-risk': risk, 'aria-label': `Permissão: ${risk}` });
    for (const d of Object.values(Decision)) {
      const o = el('option', { value: d }, d);
      if (d === Decision.ALLOW && ALWAYS.has(risk)) o.disabled = true;
      sel.append(o);
    }
    sel.value = core.db.settings.policy[risk];
    sel.addEventListener('change', () => { try { core.setPolicy(risk, sel.value); } catch (e) { notice(e.message); sel.value = core.db.settings.policy[risk]; } });
    box.append(el('div', { class: 'perm-row' }, el('span', {}, risk === Risk.SENSITIVE ? 'sensível' : risk), sel));
  }
  const modes = $('modeList'); modes.replaceChildren();
  for (const m of ['discreto', 'equilibrado', 'participativo']) {
    const r = el('input', { type: 'radio', name: 'mode', value: m });
    r.checked = core.db.settings.mode === m;
    r.addEventListener('change', () => core.setMode(m));
    modes.append(el('label', { class: 'mode-row' }, el('span', {}, m), r));
  }
  $('speakChk').checked = core.db.settings.speak;
}
$('speakChk').addEventListener('change', (e) => core.setSpeak(e.target.checked));
$('ver').textContent = `v${VERSION}`;

// ---------------------------------------------------------------- offline
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => { /* sem offline: o app continua funcionando online */ });
}
