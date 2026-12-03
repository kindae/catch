// Banc visuel de l'interface : affiche un écran avec des données factices.
//   dev/ui.html?screen=main|select|options|pause|results|hud|touch
//   options : &training=1 (pause / HUD d'entraînement), &won=0 (défaite), &mode=quick|tournament|survival,
//             &side=1 (choix de l'adversaire), &fighter=1 (index dans le roster)
// window.__uiReady passe à true quand l'écran est prêt ; window.__uiCheck() liste les
// débordements (hors écran, texte rogné) et chevauchements entre éléments d'interface.
import '../src/ui/styles.css';
import { Roster } from '../src/data/roster.js';
import { Match } from '../src/logic/match.js';
import { Settings } from '../src/app/settings.js';
import { Game, Mode } from '../src/app/game.js';
import { Hud } from '../src/ui/hud.js';
import { TouchControls } from '../src/ui/touch.js';
import { PlayerInput } from '../src/ui/input.js';
import {
  showMainMenu, showSelect, showOptions, showPause, showResults, createSelectState, setUiSound,
} from '../src/ui/menus.js';

const q = new URLSearchParams(location.search);
const screen = q.get('screen') || 'main';
const root = document.getElementById('root');
const log = (...a) => console.log('[ui]', ...a);
setUiSound(() => log('son ui'));

const MODES = { quick: Mode.QUICK, training: Mode.TRAINING, tournament: Mode.TOURNAMENT, survival: Mode.SURVIVAL };

function fakeMatch(training) {
  const all = Roster.playable();
  const m = new Match({ p1: all[0], p2: all[1], ai2Level: 1, training, headless: true, seed: 7 });
  m.wins = [1, 0];
  m.timerFrames = 57 * 60;
  const [a, b] = m.fighters;
  a.hp = a.data.maxHp * 0.62;
  b.hp = b.data.maxHp * 0.18;
  a.stamina = a.data.maxStamina * 0.8;
  b.stamina = b.data.maxStamina * 0.3;
  a.energy = 100;
  b.energy = 55;
  return m;
}

function fakeResult(won) {
  return {
    winner: won ? 0 : 1, p1Won: won, wins: won ? [2, 1] : [1, 2],
    stats: { hits: [23, 17], damage: [187.4, 140.2], maxCombo: [5, 3], parries: [2, 1], grabs: [3, 2],
      powers: [2, 1], transforms: [1, 0], ults: [0, 0], ticks: 9000 },
    p1: 'mokonzi', p2: 'nkosi', reason: 'ko', ticks: 9000,
  };
}

/** Boucle d'affichage pour le HUD et les commandes tactiles. */
function animate(fn) {
  let last = performance.now();
  const step = (now) => {
    fn(Math.min(0.1, (now - last) / 1000));
    last = now;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function build() {
  const training = q.get('training') === '1';
  switch (screen) {
    case 'main':
      showMainMenu(root, { onMode: (m) => log('mode', m), onOptions: () => log('options') });
      break;
    case 'select': {
      Game.startRun(MODES[q.get('mode')] ?? Mode.QUICK);
      const state = createSelectState();
      state.side = Number(q.get('side') || 0);
      state.sel[state.side] = Number(q.get('fighter') || 0);
      showSelect(root, {
        state,
        onPreviewFighter: (d, c) => log('prévisualisation', d.id, c),
        onStartMatch: () => log('combat !', Game.p1Id, Game.p2Id),
        onMainMenu: () => log('menu principal'),
      });
      break;
    }
    case 'options':
      showOptions(root, { onBack: () => log('retour'), onQualityChanged: (i) => log('qualité', i) });
      break;
    case 'pause': {
      const m = fakeMatch(training);
      const hud = new Hud(root, m);
      hud.update(0.016);
      showPause(root, { match: m, onResume: () => log('reprendre'), onRestart: () => log('recommencer'), onQuit: () => log('quitter') });
      break;
    }
    case 'results': {
      Game.mode = MODES[q.get('mode')] ?? Mode.QUICK;
      const won = q.get('won') !== '0';
      const r = fakeResult(won);
      let nextLabel = '';
      let unlocked = [];
      if (Game.mode === Mode.TOURNAMENT && won) { Game.runStage = 3; unlocked = ['Tenues de champion pour tous les combattants']; }
      if (Game.mode === Mode.SURVIVAL) { Game.runWins = 4; nextLabel = won ? 'Adversaire 5' : ''; }
      showResults(root, {
        result: r, nextLabel, unlocked,
        onNext: () => log('suivant'), onRematch: () => log('revanche'), onMainMenu: () => log('menu'),
      });
      break;
    }
    case 'hud':
    case 'touch': {
      const m = fakeMatch(training);
      Settings.showFps = true;
      const hud = new Hud(root, m);
      hud.onPause = () => log('pause demandée');
      let touch = null;
      if (screen === 'touch') {
        touch = new TouchControls(root, { fighter: m.fighters[0] });
        m.fighters[0].powerCd = 120;      // MYSTIQUE en recharge
        m.fighters[0].exhausted = true;   // ESQUIVE indisponible
        touch._held.punch = true;         // POING appuyé
      } else {
        hud.announce('ROUND 2', 60, [1, 0.85, 0.2]);
        hud.subtitle('« Le Chef du Ring »  —  Ici, c\'est mon quartier !', 60);
      }
      hud.combo(0, 4);
      hud.sideMsg(1, 'GARDE BRISÉE !');
      const input = new PlayerInput({ touch });
      animate((dt) => {
        // garde les messages affichés pour la capture
        hud.combo(0, 4);
        hud.sideMsg(1, 'GARDE BRISÉE !');
        input.next();
        hud.update(dt);
        if (touch) touch.update();
      });
      break;
    }
    default:
      throw new Error(`écran inconnu : ${screen}`);
  }
}

// ------------------------------------------------------------------ contrôle automatique
const CHECKED = ['c-btn', 'c-title', 'c-label', 'c-panel', 'c-check', 'c-slider-row', 'hud-txt', 'hud-bar',
  'hud-pause', 'hud-timer-box', 'hud-info', 'hud-pip'];
// paires qui se recouvrent par construction (texte du chrono dans son cadre…)
const ALLOWED = [['hud-timer', 'hud-timer-box']];

/** Calque d'un élément : HUD ou écran (la pause recouvre le HUD par construction). */
function layerOf(e) {
  return e.closest('.c243-layer');
}

/** Élément entièrement masqué par un ancêtre qui rogne (liste déroulante des options). */
function clipped(e) {
  const r = e.getBoundingClientRect();
  for (let p = e.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === 'auto' || o === 'scroll' || o === 'hidden') {
      if (p.classList.contains('c243-layer')) return false;
      const c = p.getBoundingClientRect();
      if (r.top >= c.bottom || r.bottom <= c.top) return true;
    }
  }
  return false;
}

function cls(e) {
  return CHECKED.find((c) => e.classList.contains(c));
}

window.__uiCheck = () => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const issues = [];
  const els = [...document.querySelectorAll(CHECKED.map((c) => `.${c}`).join(','))]
    .filter((e) => e.offsetParent !== null || e.getClientRects().length > 0)
    .filter((e) => getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden')
    .filter((e) => !clipped(e));
  const name = (e) => `${cls(e)}「${(e.textContent || '').trim().slice(0, 28)}」`;
  for (const e of els) {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) {
      issues.push(`hors écran : ${name(e)} [${r.left.toFixed(0)},${r.top.toFixed(0)} → ${r.right.toFixed(0)},${r.bottom.toFixed(0)}]`);
    }
    if ((e.classList.contains('c-btn') || e.classList.contains('c-label')) && e.scrollWidth > e.clientWidth + 2
      && getComputedStyle(e).overflowX !== 'visible') {
      issues.push(`texte rogné : ${name(e)}`);
    }
  }
  // chevauchements entre éléments qui ne sont pas parent/enfant
  for (let i = 0; i < els.length; i++) {
    for (let j = i + 1; j < els.length; j++) {
      const a = els[i], b = els[j];
      if (a.contains(b) || b.contains(a)) continue;
      if (layerOf(a) !== layerOf(b)) continue;
      if (ALLOWED.some(([x, y]) => (a.classList.contains(x) && b.classList.contains(y)) || (a.classList.contains(y) && b.classList.contains(x)))) continue;
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (ox > 2 && oy > 2) issues.push(`chevauchement : ${name(a)} × ${name(b)} (${ox.toFixed(0)}x${oy.toFixed(0)})`);
    }
  }
  return issues;
};

try {
  build();
} catch (e) {
  document.getElementById('err').textContent = String(e && e.stack || e);
  throw e;
}
// deux images pour laisser le HUD se mettre en place
requestAnimationFrame(() => requestAnimationFrame(() => { window.__uiReady = true; }));
