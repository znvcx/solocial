#!/usr/bin/env node
// Amélioration automatique de Solocial : une tâche par exécution, puis un commit sur main.
//
// Usage :
//   node scripts/auto-improve/run.mjs             exécute la tâche suivante du catalogue
//   node scripts/auto-improve/run.mjs --list      affiche le catalogue et l'état
//   node scripts/auto-improve/run.mjs --task <id> exécute une tâche précise
//   node scripts/auto-improve/run.mjs --dry       affiche la tâche prévue sans rien lancer
//   node scripts/auto-improve/run.mjs --reset     repart de la première tâche
//   node scripts/auto-improve/run.mjs --issues    corrige la plus ancienne issue auto-improve ouverte (commit local avec Fixes #N)
//   node scripts/auto-improve/run.mjs --issue <n> corrige l'issue n, même si elle a déjà été tentée
//   node scripts/auto-improve/run.mjs --import-constats  publie constats.md en issues GitHub
//
// Garde-fous : arbre git propre exigé, branche main, aucune modification des fichiers protégés,
// taille limitée, lint + tests verts sinon retour arrière complet. Aucun push.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = path.join(ROOT, '.auto-improve');
const STATE_FILE = path.join(DIR, 'state.json');
const LOCK_FILE = path.join(DIR, 'run.lock');
const SUMMARY_FILE = path.join(DIR, 'summary.md');
// Constats non corrigés : Claude les écrit ici, puis le script les publie en issues GitHub (voir publishFindings).
const PENDING_FILE = path.join(DIR, 'constats-a-publier.md');
// Ancien journal des constats (avant la publication en issues) : repris par --import-constats.
const LEGACY_FILE = path.join(DIR, 'constats.md');
const PENDING_REL = path.relative(ROOT, PENDING_FILE).replaceAll('\\', '/');
const ISSUE_BODY_FILE = path.join(DIR, 'issue-body.md');
const LOG_DIR = path.join(DIR, 'logs');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TASKS = JSON.parse(fs.readFileSync(path.join(HERE, 'tasks.json'), 'utf8'));
// Réglages propres au projet : nom, fichier de contexte, fichiers protégés, vérifications, règles en plus.
const CONFIG = JSON.parse(fs.readFileSync(path.join(HERE, 'config.json'), 'utf8'));

const DEFAULT_MODELS = { claude: 'sonnet', agy: 'gemini-4-hydrogen-medium', codex: 'gpt-6.2-sol:medium' };
const PROVIDER_NAMES = { claude: 'Claude', agy: 'Antigravity', codex: 'Codex' };
const EFFORT = 'medium';
const CLAUDE_TIMEOUT_MS = 45 * 60 * 1000;
const MAX_CHANGED_LINES = CONFIG.maxChangedLines ?? 400;
const MAX_FILES = CONFIG.maxFiles ?? 25;

// Fichiers qu'une exécution automatique ne doit jamais modifier : retour arrière si c'est le cas.
const PROTECTED = [...CONFIG.protected, '^[.]auto-improve/', '^scripts/auto-improve/'].map((re) => new RegExp(re));

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const PROVIDER = Object.hasOwn(PROVIDER_NAMES, option('provider') ?? '') ? option('provider') : 'claude';
const MODEL = (option('model') || '').trim() || DEFAULT_MODELS[PROVIDER];

function resolveAgyBin() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const candidate = path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'agy';
}

function resolveCodexBin() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const candidate = path.join(process.env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'codex';
}

function resolveProviderBin() {
  if (PROVIDER === 'agy') return resolveAgyBin();
  return PROVIDER === 'codex' ? resolveCodexBin() : 'claude';
}

// Un modèle Codex s'écrit « nom:effort ». Le bac à sable limite l'écriture au projet (.git exclu), sans réseau.
function codexArgs() {
  const [model, effort = EFFORT] = MODEL.split(':');
  return ['exec', '--json', '--ephemeral', '--sandbox', 'workspace-write', '--model', model,
    '-c', `model_reasoning_effort=${effort}`, '-c', 'approval_policy=never', '-'];
}

const say = (msg = '') => console.log(msg);
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function git(...gitArgs) {
  const r = spawnSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${gitArgs.join(' ')} : ${(r.stderr || r.stdout || '').trim()}`);
  return r.stdout;
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { next: 0, history: [] };
  }
}

function saveState(state) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

function printList(state) {
  say(`Catalogue : ${TASKS.length} tâches. Prochaine : ${TASKS[state.next % TASKS.length].id}\n`);
  TASKS.forEach((t, i) => {
    const last = [...state.history].reverse().find((h) => h.id === t.id);
    const mark = i === state.next % TASKS.length ? '→' : ' ';
    const result = last ? `${last.outcome} (${last.date.slice(0, 10)})` : 'jamais exécutée';
    say(`${mark} ${String(i + 1).padStart(2)}. [${t.area}] ${t.id} — ${t.title}${t.sensitive ? ' ⚠ sensible' : ''}  ${result}`);
  });
}

function buildPrompt(task) {
  const scope =
    task.scope === 'report'
      ? `Cette tâche est un AUDIT : ne modifie aucun fichier du projet. Consigne uniquement tes constats dans ${PENDING_REL} (règle 10).`
      : 'Corrige UN problème réel et vérifié (ou quelques corrections minuscules et liées), avec le minimum de changements.';
  const rule10 = task.issue
    ? "10. Ce mode corrige une issue GitHub existante : n'écris aucun constat dans un fichier. Si tu ne peux pas la corriger en sûreté, explique pourquoi dans le résumé (règle 9)."
    : `10. Les problèmes réels que tu décides de ne pas corriger (trop vastes, risqués, interdits par la règle 3) vont dans ${PENDING_REL} : ajoute à la fin du fichier (sans écraser) un bloc « ## titre court » avec Fichier (chemin:ligne), Problème (deux lignes au plus) et Correction proposée. Chaque bloc deviendra une issue GitHub ; ne crée aucune issue toi-même et n'écris aucun autre fichier de constats.`;
  return `Tu améliores de façon ciblée le projet ${CONFIG.name} (${CONFIG.stack}). Lis ${CONFIG.contextFile} en premier : il décrit l'architecture, les commandes et les règles de travail.

Tâche du jour : [${task.area}] ${task.title}
${task.focus}

L'axe indique où chercher, pas une obligation de trouver quelque chose. ${scope}

Règles :
1. Chaque constat doit être vérifié dans le code (fichier:ligne). N'invente rien, ne devine pas : si tu n'es pas sûr, ne modifie pas.
2. Au plus ${MAX_CHANGED_LINES} lignes modifiées et ${MAX_FILES} fichiers. Pas de refactoring large, pas de reformatage, pas de changement de style.
3. Ne modifie jamais : ${CONFIG.protectedText}, ni .auto-improve/. Si une correction exige l'un d'eux, ${task.issue ? 'explique-le dans le résumé (règle 9)' : 'consigne-la dans les constats (règle 10)'}.
4. Ne supprime rien sans avoir vérifié par recherche dans tout le projet (imports dynamiques et lazy compris) que c'est inutilisé.
5. ${CONFIG.projectRule}
6. N'exécute aucun commit, push, git add ni git stash. Ne lance aucun serveur.
7. Vérifie avec : ${CONFIG.checks.map((c) => c.label).join(', puis ')}. Si une vérification échoue à cause de ton changement, corrige-le ou annule-le.
8. S'il n'y a rien d'utile à faire sur cet axe, ne modifie rien : c'est un résultat acceptable.
9. Quand tu as fini, écris ${path.relative(ROOT, SUMMARY_FILE).replaceAll('\\', '/')} en français :
   - première ligne : le message de commit, au format « type(scope): message » (type parmi fix, feat, refactor, perf, test, docs, chore ; moins de 72 caractères). Si tu n'as rien modifié, écris « aucun changement ».
   - ensuite, au plus huit lignes : le problème, la correction, comment le vérifier.
${rule10}${task.sensitive ? `\n11. Zone SENSIBLE (sécurité, paiement ou chiffrement) : ne modifie que ce que tu peux prouver faux ou dangereux, par le plus petit changement possible. Au moindre doute, ${task.issue ? 'explique' : 'consigne'} au lieu de modifier.` : ''}`;
}

function extractUsageEntries(evt) {
  if (PROVIDER === 'agy') {
    const u = evt?.result?.usage;
    if (!u || typeof u !== 'object') return [];
    const inputTokens = Number(u.input_tokens) || 0;
    const outputTokens = Number(u.output_tokens) || 0;
    const thinkingTokens = Number(u.thinking_tokens) || 0;
    const cacheReadTokens = Number(u.cache_read_tokens) || 0;
    const totalTokens = Number(u.total_tokens) || (inputTokens + outputTokens + thinkingTokens + cacheReadTokens);
    return totalTokens > 0 ? [{ provider: 'agy', model: MODEL, inputTokens, outputTokens, thinkingTokens, cacheReadTokens, cacheCreationTokens: 0, totalTokens, costUsd: 0 }] : [];
  }
  if (evt?.modelUsage && typeof evt.modelUsage === 'object') {
    return Object.entries(evt.modelUsage).map(([m, s]) => {
      const inputTokens = Number(s.inputTokens) || 0;
      const outputTokens = Number(s.outputTokens) || 0;
      const thinkingTokens = Number(s.thinkingTokens) || 0;
      const cacheReadTokens = Number(s.cacheReadInputTokens) || 0;
      const cacheCreationTokens = Number(s.cacheCreationInputTokens) || 0;
      return {
        provider: 'claude',
        model: m,
        inputTokens,
        outputTokens,
        thinkingTokens,
        cacheReadTokens,
        cacheCreationTokens,
        totalTokens: inputTokens + outputTokens + thinkingTokens + cacheReadTokens + cacheCreationTokens,
        costUsd: Number(s.costUSD) || 0,
      };
    });
  }
  return [];
}

// Événements JSONL de `codex exec --json`.
function handleCodexEvent(evt, write) {
  const item = evt.item;
  if (evt.type === 'item.completed' && item?.type === 'agent_message') write(`${item.text}\n`);
  else if (evt.type === 'item.started' && item?.type === 'command_execution') write(`[outil] ${item.command}\n`);
  else if (evt.type === 'item.completed' && item?.type === 'file_change') {
    write(`[outil] fichiers : ${(item.changes || []).map((c) => c.path).join(', ')}\n`);
  } else if (evt.type === 'turn.failed') write(`\nErreur : ${evt.error?.message || 'échec Codex'}\n`);
  else if (evt.type === 'error') write(`\nAvertissement Codex : ${evt.message}\n`);
  else if (evt.type === 'turn.completed' && evt.usage) {
    // Chez OpenAI, le cache est compris dans l'entrée et la réflexion dans la sortie.
    const u = evt.usage;
    const cacheReadTokens = Number(u.cached_input_tokens) || 0;
    const thinkingTokens = Number(u.reasoning_output_tokens) || 0;
    const input = Number(u.input_tokens) || 0;
    const output = Number(u.output_tokens) || 0;
    const entry = {
      provider: 'codex',
      model: MODEL,
      inputTokens: Math.max(0, input - cacheReadTokens),
      outputTokens: Math.max(0, output - thinkingTokens),
      thinkingTokens,
      cacheReadTokens,
      cacheCreationTokens: 0,
      totalTokens: input + output,
      costUsd: 0,
    };
    process.stdout.write(`\n__AIM_USAGE__ ${JSON.stringify({ entries: [entry] })}\n`);
  }
}

function runClaude(prompt, logPath) {
  return new Promise((resolve) => {
    const cmd = resolveProviderBin();
    let cliArgs;
    if (PROVIDER === 'agy') {
      cliArgs = ['--model', MODEL, '--effort', EFFORT, '--dangerously-skip-permissions', '--output-format', 'stream-json', '-p', prompt];
    } else if (PROVIDER === 'codex') {
      cliArgs = codexArgs();
    } else {
      cliArgs = [
        '-p',
        '--model', MODEL,
        '--effort', EFFORT,
        '--permission-mode', 'acceptEdits',
        '--no-session-persistence',
        '--output-format', 'stream-json',
        '--verbose',
        '--allowedTools',
        ['Read', 'Edit', 'Write', 'Grep', 'Glob', ...CONFIG.allowedBash.map((c) => `Bash(${c})`)].join(','),
      ];
    }
    const out = fs.createWriteStream(logPath);
    const child = spawn(cmd, cliArgs, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => {
      say(`⏱ Délai dépassé : arrêt de ${PROVIDER_NAMES[PROVIDER]}.`);
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
      else child.kill('SIGKILL');
    }, CLAUDE_TIMEOUT_MS);
    const writeVisible = (text) => {
      process.stdout.write(text);
      out.write(text);
    };
    let lineBuf = '';
    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let evt;
      try {
        evt = JSON.parse(trimmed);
      } catch {
        writeVisible(`${line}\n`);
        return;
      }
      if (PROVIDER === 'codex') return handleCodexEvent(evt, writeVisible);
      if (PROVIDER === 'agy') {
        if (evt.event === 'step_update' && evt.step_update) {
          const su = evt.step_update;
          if (typeof su.text_delta === 'string' && su.text_delta.length > 0) writeVisible(su.text_delta);
          else if (su.step_type === 'tool_call' && su.state === 'ACTIVE' && su.tool_name) writeVisible(`\n[outil] ${su.tool_name}\n`);
        } else if (evt.event === 'result') {
          if (evt.result?.error) writeVisible(`\nErreur : ${evt.result.error}\n`);
          const entries = extractUsageEntries(evt);
          if (entries.length > 0) process.stdout.write(`\n__AIM_USAGE__ ${JSON.stringify({ entries })}\n`);
        }
        return;
      }
      if (evt.type === 'assistant' && Array.isArray(evt.message?.content)) {
        for (const block of evt.message.content) {
          if (block.type === 'text' && block.text) writeVisible(`${block.text}\n`);
          else if (block.type === 'tool_use' && block.name) writeVisible(`[outil] ${block.name}\n`);
        }
      } else if (evt.type === 'result') {
        if (evt.is_error && evt.result) writeVisible(`\nErreur : ${evt.result}\n`);
        const entries = extractUsageEntries(evt);
        if (entries.length > 0) process.stdout.write(`\n__AIM_USAGE__ ${JSON.stringify({ entries })}\n`);
      }
    };
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    child.stdout.on('data', (chunk) => {
      lineBuf += stdoutDecoder.write(chunk);
      let nl;
      while ((nl = lineBuf.indexOf('\n')) !== -1) {
        handleLine(lineBuf.slice(0, nl));
        lineBuf = lineBuf.slice(nl + 1);
      }
    });
    child.stderr.on('data', (chunk) => writeVisible(stderrDecoder.write(chunk)));
    child.on('error', (err) => {
      clearTimeout(timer);
      out.end();
      say(`Impossible de lancer « ${PROVIDER} » : ${err.message}`);
      resolve(1);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      lineBuf += stdoutDecoder.end();
      const stderrTail = stderrDecoder.end();
      if (stderrTail) writeVisible(stderrTail);
      if (lineBuf.trim()) handleLine(lineBuf);
      out.end();
      resolve(code ?? 1);
    });
    if (PROVIDER === 'agy') child.stdin.end();
    else child.stdin.end(prompt);
  });
}

function runCheck(check, files) {
  if (check.kind === 'php-lint') {
    // Syntaxe de chaque fichier PHP modifié ou ajouté (les fichiers supprimés sont ignorés).
    const php = files.filter((f) => f.endsWith('.php') && fs.existsSync(path.join(ROOT, f)));
    for (const f of php) {
      const r = spawnSync('php', ['-l', f], { cwd: ROOT, encoding: 'utf8' });
      if (r.status !== 0) return r;
    }
    return { status: 0 };
  }
  if (check.kind === 'js-lint') {
    // Syntaxe de chaque fichier JS/MJS modifié ou ajouté (les fichiers supprimés sont ignorés).
    const js = files.filter((f) => /\.(m?js)$/.test(f) && fs.existsSync(path.join(ROOT, f)));
    for (const f of js) {
      const r = spawnSync(process.execPath, ['--check', f], { cwd: ROOT, encoding: 'utf8' });
      if (r.status !== 0) return r;
    }
    return { status: 0 };
  }
  return spawnSync(check.command, { cwd: ROOT, encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024 });
}

function changedFiles() {
  return git('status', '--porcelain', '-z', '--untracked-files=all')
    .split('\0')
    .filter(Boolean)
    .map((line) => line.slice(3).replaceAll('\\', '/'));
}

function rollback(startHead) {
  git('reset', '--hard', startHead);
  git('clean', '-fd');
}

function readSummary() {
  try {
    return fs.readFileSync(SUMMARY_FILE, 'utf8').trim();
  } catch {
    return '';
  }
}

// Constats → issues GitHub. Chaque bloc « ## titre » du fichier en attente devient une issue
// (label source:auto-improve : une passe sur les issues les reprend, comme les autres).
// Un titre déjà présent dans une issue (ouverte ou fermée) n'est pas recréé. Les blocs en échec
// restent dans le fichier et sont repris au prochain passage.
const ISSUE_LABELS = {
  'source:auto-improve': ['EDEDED', 'Signalé par le script d\'amélioration automatique local'],
};

function gh(ghArgs) {
  const r = spawnSync('gh', ghArgs, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`commande « gh » indisponible : ${r.error.message}`);
  return r;
}

function ghOrThrow(ghArgs) {
  const r = gh(ghArgs);
  if (r.status !== 0) throw new Error(`gh ${ghArgs.join(' ')} : ${(r.stderr || r.stdout || '').trim()}`);
  return r.stdout;
}

function readPendingFindings() {
  let text = '';
  try {
    text = fs.readFileSync(PENDING_FILE, 'utf8');
  } catch {
    return [];
  }
  const blocks = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) blocks.push({ title: line.slice(3).trim(), lines: [] });
    else if (blocks.length) blocks[blocks.length - 1].lines.push(line);
  }
  return blocks.filter((b) => b.title).map((b) => ({ title: b.title, body: b.lines.join('\n').trim() }));
}

// Reprend les constats déjà consignés dans constats.md (passages antérieurs) et les publie en issues.
// constats.md n'est supprimé qu'une fois la publication terminée ; les blocs en échec restent dans le fichier en attente.
function importFindings() {
  let legacy = '';
  try {
    legacy = fs.readFileSync(LEGACY_FILE, 'utf8');
  } catch {
    return say('Aucun constats.md à importer.');
  }
  const pending = fs.existsSync(PENDING_FILE) ? fs.readFileSync(PENDING_FILE, 'utf8') : '';
  fs.writeFileSync(PENDING_FILE, `${pending.trimEnd()}

${legacy.trim()}
`);
  publishFindings({ id: 'import-constats' });
  fs.rmSync(LEGACY_FILE, { force: true });
  say(`constats.md importé et supprimé.`);
}

function publishFindings(task) {
  const blocks = readPendingFindings();
  if (blocks.length === 0) return;
  say(`Constats à publier en issues GitHub : ${blocks.length}.`);

  for (const [name, [color, description]] of Object.entries(ISSUE_LABELS)) {
    ghOrThrow(['label', 'create', name, '--color', color, '--description', description, '--force']);
  }
  const known = new Set(
    JSON.parse(ghOrThrow(['issue', 'list', '--state', 'all', '--limit', '1000', '--json', 'title'])).map((i) => i.title),
  );

  const failed = [];
  for (const b of blocks) {
    if (known.has(b.title)) {
      say(`Issue déjà existante : ${b.title}`);
      continue;
    }
    known.add(b.title);
    fs.writeFileSync(ISSUE_BODY_FILE, `${b.body}\n\n---\nConsigné automatiquement par scripts/auto-improve/run.mjs (tâche ${task.id}).\n`);
    const r = gh(['issue', 'create', '--title', b.title, '--body-file', ISSUE_BODY_FILE, '--label', Object.keys(ISSUE_LABELS).join(',')]);
    if (r.status === 0) {
      say(`Issue créée : ${r.stdout.trim()}`);
    } else {
      failed.push(b);
      say(`Échec pour « ${b.title} » : ${(r.stderr || r.stdout || '').trim()}`);
    }
  }
  fs.rmSync(ISSUE_BODY_FILE, { force: true });

  if (failed.length) {
    fs.writeFileSync(PENDING_FILE, failed.map((b) => `## ${b.title}\n\n${b.body}\n`).join('\n'));
    say(`${failed.length} constat(s) non publié(s) : ils restent dans ${PENDING_REL}.`);
  } else {
    fs.rmSync(PENDING_FILE, { force: true });
  }
}

// Issues à corriger : les issues ouvertes portant le label source:auto-improve, les plus anciennes d'abord.
// Une issue déjà tentée (commit ou échec) n'est pas reprise, sauf demandée explicitement avec --issue N.
const ISSUE_SOURCE = 'source:auto-improve';

async function pickIssue(number, state) {
  const issues = JSON.parse(
    ghOrThrow(['issue', 'list', '--state', 'open', '--label', ISSUE_SOURCE, '--limit', '200', '--json', 'number,title,body']),
  );
  let issue;
  if (number) {
    issue = issues.find((i) => i.number === Number(number));
  } else {
    const tried = new Set(state.history.map((h) => h.id));
    issue = issues.sort((a, b) => a.number - b.number).find((i) => !tried.has(`issue-${i.number}`));
  }
  if (!issue) return null;
  return {
    id: `issue-${issue.number}`,
    issue: issue.number,
    area: 'issue',
    title: `#${issue.number} ${issue.title}`,
    focus: `Issue GitHub #${issue.number} : corrige le problème qu'elle décrit. Si le problème n'existe pas ou ne peut pas être corrigé sans risque, ne modifie rien et explique-le.\n\n${issue.body || ''}`,
    scope: 'fix',
    sensitive: true,
  };
}

async function main() {
  const state = loadState();

  if (flag('list')) return printList(state);
  if (flag('import-constats')) return importFindings();
  if (flag('reset')) {
    saveState({ ...state, next: 0 });
    return say('Catalogue remis à la première tâche.');
  }

  const issueMode = flag('issues') || option('issue') !== undefined;
  const forced = issueMode ? true : option('task');
  let index = state.next % TASKS.length;
  let task;
  if (issueMode) {
    task = await pickIssue(option('issue'), state);
    if (!task) {
      return say(
        option('issue')
          ? `Issue #${option('issue')} introuvable parmi les issues auto-improve ouvertes.`
          : 'Aucune issue auto-improve à corriger (toutes ont déjà été tentées).',
      );
    }
    say(`\n=== ${CONFIG.name} : issue #${task.issue} ===`);
  } else {
    if (forced) {
      index = TASKS.findIndex((t) => t.id === forced);
      if (index < 0) throw new Error(`Tâche inconnue : ${forced}. Voir --list.`);
    }
    task = TASKS[index];
    say(`\n=== ${CONFIG.name} : tâche ${index + 1}/${TASKS.length} ===`);
  }
  say(`[${task.area}] ${task.title}${task.sensitive ? '  (zone sensible : relis le commit)' : ''}\n`);
  if (flag('dry')) return say('(simulation : rien n\'est lancé)');

  // Contrôles préalables.
  if (git('rev-parse', '--abbrev-ref', 'HEAD').trim() !== 'main') throw new Error('Tu n\'es pas sur la branche main : arrêt.');
  if (git('status', '--porcelain').trim()) {
    throw new Error('Des modifications non commitées existent : commite-les ou mets-les de côté, puis relance.');
  }
  if (spawnSync(resolveProviderBin(), ['--version'], { windowsHide: true }).status !== 0) {
    const tool = { claude: 'Claude Code', agy: 'Antigravity CLI', codex: 'Codex CLI' }[PROVIDER];
    throw new Error(`La commande « ${PROVIDER} » est introuvable (${tool} doit être installé et connecté).`);
  }

  fs.mkdirSync(LOG_DIR, { recursive: true });
  if (fs.existsSync(LOCK_FILE)) {
    const rawPid = fs.readFileSync(LOCK_FILE, 'utf8').trim();
    const pid = Number(rawPid);
    let pidAlive = false;
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
        pidAlive = true;
      } catch (err) {
        pidAlive = err?.code === 'EPERM';
      }
    }
    const age = Date.now() - fs.statSync(LOCK_FILE).mtimeMs;
    if (pidAlive && age < 2 * 60 * 60 * 1000) {
      throw new Error('Une autre exécution est en cours (.auto-improve/run.lock). Supprime ce fichier si ce n\'est pas le cas.');
    }
    if (!pidAlive) {
      say(`[avertissement] Verrou orphelin détecté (${LOCK_FILE}, PID ${rawPid || 'inconnu'} inactif) : écrasement.`);
    }
  }
  fs.writeFileSync(LOCK_FILE, String(process.pid));

  const startHead = git('rev-parse', 'HEAD').trim();
  const logPath = path.join(LOG_DIR, `${stamp()}-${task.id}.log`);
  let outcome = 'échec';
  let detail = '';

  try {
    fs.rmSync(SUMMARY_FILE, { force: true });
    const code = await runClaude(buildPrompt(task), logPath);
    say('');

    if (code !== 0) {
      detail = `${PROVIDER_NAMES[PROVIDER]} (${MODEL}) s'est terminé avec le code ${code}.`;
      rollback(startHead);
    } else {
      const files = changedFiles().filter((f) => !f.startsWith('.auto-improve/'));
      if (files.length === 0) {
        outcome = 'rien à faire';
        detail = 'Aucun changement proposé.';
      } else if (task.scope === 'report') {
        outcome = 'échec';
        detail = 'Audit : des fichiers ont été modifiés alors que la tâche est en lecture seule.';
        rollback(startHead);
      } else {
        const bad = files.filter((f) => PROTECTED.some((re) => re.test(f)));
        git('add', '-A');
        const stat = git('diff', '--cached', '--numstat').trim().split('\n').filter(Boolean);
        const lines = stat.reduce((n, l) => {
          const [a, d] = l.split('\t');
          return n + (Number(a) || 0) + (Number(d) || 0);
        }, 0);
        git('reset', '-q');

        if (bad.length) {
          detail = `Fichiers protégés modifiés (${bad.join(', ')}) : retour arrière.`;
          rollback(startHead);
        } else if (lines > MAX_CHANGED_LINES || files.length > MAX_FILES) {
          detail = `Changement trop gros (${lines} lignes, ${files.length} fichiers) : retour arrière.`;
          rollback(startHead);
        } else {
          let failed = null;
          let failOutput = '';
          for (const check of CONFIG.checks) {
            say(`Vérification : ${check.label} …`);
            const r = runCheck(check, files);
            if (r.status !== 0) {
              failed = check.label;
              failOutput = `${r.stdout ?? ''}${r.stderr ?? ''}`;
              break;
            }
          }
          if (failed) {
            detail = `${failed} en échec : retour arrière.`;
            fs.appendFileSync(logPath, `

--- ${detail}
${failOutput}`);
            rollback(startHead);
          } else {
            const summary = readSummary();
            const lines0 = summary.split('\n');
            let subject = lines0[0]?.replace(/^[«"\s]+|[»"\s]+$/g, '') ?? '';
            if (!/^[a-z]+(\([^)]+\))?: .{3,}/.test(subject)) subject = `chore(auto): ${task.title.toLowerCase()}`;
            const body = lines0.slice(1).join('\n').trim();
            const email = { claude: 'noreply@anthropic.com', agy: 'noreply@antigravity.google', codex: 'noreply@openai.com' }[PROVIDER];
            const coAuthor = `${PROVIDER_NAMES[PROVIDER]} (${MODEL}) <${email}>`;
            const message = `${subject}\n\n${body ? `${body}\n\n` : ''}${task.issue ? `Fixes #${task.issue}\n\n` : ''}Tâche automatique : ${task.id}\n\nCo-Authored-By: ${coAuthor}`;
            git('add', '-A');
            git('commit', '-m', message);
            outcome = 'commit';
            detail = `${git('rev-parse', '--short', 'HEAD').trim()} ${subject} (${lines} lignes, ${files.length} fichier(s))`;
          }
        }
      }
    }
  } catch (err) {
    detail = err instanceof Error ? err.message : String(err);
    try {
      rollback(startHead);
    } catch {
      // l'état git est signalé ci-dessous
    }
  } finally {
    fs.rmSync(LOCK_FILE, { force: true });
  }

  try {
    publishFindings(task);
  } catch (err) {
    say(`Constats non publiés : ${err instanceof Error ? err.message : String(err)}`);
    say(`Ils restent dans ${PENDING_REL} et seront repris au prochain passage.`);
  }

  // En cas d'échec, on n'avance pas next pour ne pas sauter d'axe lors d'un incident passager.
  state.history.push({ id: task.id, date: new Date().toISOString(), outcome, detail });
  state.history = state.history.slice(-300);
  if (!forced && outcome !== 'échec') state.next = (index + 1) % TASKS.length;
  saveState(state);

  say(`\n=== Résultat : ${outcome} ===`);
  if (detail) say(detail);
  if (outcome === 'commit') say('Commit créé sur main (non poussé). Pour l\'annuler : git revert HEAD');
  say(`Journal : ${path.relative(ROOT, logPath)}`);
  if (outcome === 'échec') process.exitCode = 1;
}

main().catch((err) => {
  console.error(`\nErreur : ${err.message}`);
  process.exitCode = 1;
});
