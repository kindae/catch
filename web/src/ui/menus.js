// Écrans de menu en DOM : accueil, sélection, options, pause (+ options d'entraînement et
// guide des commandes), résultats. Port des écrans de scripts/main.gd et du thème
// scripts/ui/ui_theme.gd (jaune / rouge / bleu du drapeau).
//
// Chaque fonction show…(root, ctx) construit un écran dans `root` (conteneur plein écran
// au-dessus du canvas 3D) et renvoie { el, layer, destroy() }. Un seul écran à la fois par
// emplacement : 'screen' (accueil, sélection, options, résultats) et 'pause' (superposé au HUD),
// comme _screen et _pause de main.gd. Les écrans sont reconstruits au redimensionnement
// (positions calculées comme dans Godot à partir de la taille virtuelle).
//
// La scène 3D de fond (arène + personnage de prévisualisation) appartient à l'intégration :
// l'écran de sélection appelle ctx.onPreviewFighter(data, costume) à chaque changement.
import { Roster } from '../data/roster.js';
import { Settings, QUALITY_NAMES, DIFFICULTY_NAMES } from '../app/settings.js';
import { Game, Mode, MODE_NAMES, VERSION } from '../app/game.js';
import { UiLayer, cssColor, lightened } from './hud.js';

// ------------------------------------------------------------------ thème
export const YELLOW = [0.97, 0.84, 0.1];
export const RED = [0.82, 0.06, 0.09];
export const BLUE = [0.0, 0.5, 0.95];

let uiSound = null;
/** Son joué par chaque bouton (Sfx.play('ui') dans Godot). */
export function setUiSound(fn) { uiSound = fn; }
function click() { if (uiSound) uiSound(); }

function el(tag, cls, parent, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

/** UiTheme.title : grand texte contouré. */
export function title(text, size = 64, color = YELLOW, parent = null) {
  const t = el('div', 'c-title', parent, text);
  t.style.fontSize = `${size}px`;
  t.style.color = cssColor(color);
  return t;
}

/** UiTheme.button : bouton du thème (largeur minimale, hauteur 54). */
export function button(text, cb, minW = 360, parent = null) {
  const b = el('button', 'c-btn', parent, text);
  b.type = 'button';
  b.style.minWidth = `${minW}px`;
  b.addEventListener('click', () => { click(); cb(); });
  return b;
}

/** OptionButton : liste déroulante habillée comme un bouton. */
function optionButton(items, selected, onChange, minW, parent) {
  const s = el('select', 'c-btn c-select', parent);
  s.style.minWidth = `${minW}px`;
  items.forEach((it, i) => {
    const o = el('option', null, s, typeof it === 'string' ? it : it.text);
    o.value = String(i);
    if (typeof it === 'object' && it.disabled) o.disabled = true;
  });
  s.value = String(selected);
  s.addEventListener('change', () => onChange(Number(s.value)));
  return s;
}

/** CheckButton : libellé à gauche, interrupteur à droite. */
function checkButton(text, value, onToggle, parent) {
  const lab = el('label', 'c-check', parent);
  el('span', 'c-check-text', lab, text);
  const inp = el('input', null, lab);
  inp.type = 'checkbox';
  inp.checked = !!value;
  el('span', 'c-switch', lab);
  // CheckButton de main.gd : muet (seul UiTheme.button joue « ui »)
  inp.addEventListener('change', () => onToggle(inp.checked));
  return lab;
}

/** Ligne libellé (300 px) + HSlider (340 x 40) de _slider. */
function slider(text, value, lo, hi, onChange, parent) {
  const row = el('div', 'c-slider-row', parent);
  el('span', 'c-slider-label', row, text);
  const r = el('input', 'c-slider', row);
  r.type = 'range';
  r.min = String(lo); r.max = String(hi); r.step = '0.05';
  r.value = String(value);
  const paint = () => {
    const t = (Number(r.value) - lo) / (hi - lo);
    r.style.setProperty('--fill', `${(t * 100).toFixed(1)}%`);
  };
  paint();
  r.addEventListener('input', () => { paint(); onChange(Number(r.value)); });
  return row;
}

function panel(parent, cls = '') {
  return el('div', `c-panel ${cls}`.trim(), parent);
}

function label(text, parent, size = 22, color = null, cls = '') {
  const l = el('div', `c-label ${cls}`.trim(), parent, text);
  if (size !== 22) l.style.fontSize = `${size}px`;
  if (color) l.style.color = color;
  return l;
}

/** String.capitalize de Godot (pour les clés de statistiques). */
function capitalize(s) {
  return s.replace(/_/g, ' ').replace(/(^|\s)(\S)/g, (m, a, b) => a + b.toUpperCase());
}

// ------------------------------------------------------------------ emplacements
const slots = new WeakMap();

function slotMap(root) {
  let m = slots.get(root);
  if (!m) { m = new Map(); slots.set(root, m); }
  return m;
}

/** Ferme l'écran de l'emplacement (`_set_screen(null)` / fermeture de la pause). */
export function clearScreen(root, slot = 'screen') {
  const m = slotMap(root);
  const s = m.get(slot);
  if (s) { m.delete(slot); s.destroy(); }
}

function mount(root, slot, cls, build) {
  clearScreen(root, slot);
  const layer = new UiLayer(root, `c243-screen ${cls}`);
  const screen = {
    layer,
    el: layer.el,
    destroyed: false,
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      layer.dispose();
      const m = slotMap(root);
      if (m.get(slot) === this) m.delete(slot);
    },
  };
  const render = () => {
    layer.el.replaceChildren();
    build(layer.el, layer, screen);
  };
  layer.onResize = render;
  slotMap(root).set(slot, screen);
  render();
  return screen;
}

function place(e, x, y) {
  e.style.position = 'absolute';
  e.style.left = `${x}px`;
  e.style.top = `${y}px`;
  return e;
}

// ================================================================== menu principal
/**
 * @param {HTMLElement} root
 * @param {{onMode: (mode:number) => void, onOptions: () => void, onQuit?: () => void}} ctx
 */
export function showMainMenu(root, ctx) {
  return mount(root, 'screen', 'scr-main', (host, layer) => {
    const grad = el('div', 'main-grad', host);
    grad.style.height = `${layer.vh}px`;
    const v = place(el('div', 'c-vbox main-vbox', host), 56, 22);
    // portrait (absent de Godot, verrouillé en paysage) : boutons pleine largeur, assez hauts
    // pour le toucher (>= 44 px réels) ; le combattant de présentation reste visible dessous
    if (layer.portrait) v.style.width = `${layer.vw - 112}px`;
    title('CATCH 243', 80, YELLOW, v);
    title('LE CATCH CONGOLAIS', 26, [1, 1, 1], v);
    el('div', 'c-spacer', v).style.height = '6px';
    button('Combat rapide', () => ctx.onMode(Mode.QUICK), 360, v);
    button('Entraînement', () => ctx.onMode(Mode.TRAINING), 360, v);
    button('Tournoi de Kinshasa', () => ctx.onMode(Mode.TOURNAMENT), 360, v);
    button('Survie', () => ctx.onMode(Mode.SURVIVAL), 360, v);
    const career = button('Carrière  (bientôt)', () => {}, 360, v);
    career.disabled = true;
    button('Options', () => ctx.onOptions(), 360, v);
    // Godot : « Quitter » hors mobile ; une page web ne peut pas se fermer elle-même,
    // le bouton n'apparaît que si l'hôte (ex. application Capacitor) fournit onQuit.
    if (ctx.onQuit) button('Quitter', () => ctx.onQuit(), 360, v);
    const st = Game.stats;
    const info = label(`Victoires : ${st.wins} / ${st.fights} combats   •   Record survie : ${st.survival_best}   •   v${VERSION}`,
      host, 16, 'rgba(255,255,255,0.6)', 'main-info');
    place(info, layer.vw - 560, layer.vh - 34);
  });
}

// ================================================================== sélection
/** État de l'écran de sélection (_select_side, _sel, _costume de main.gd). */
export function createSelectState() {
  return { side: 0, sel: [0, 1], costume: [0, 0] };
}

/** Démarre la sélection pour un mode (_go_select). */
export function goSelect(root, mode, ctx) {
  Game.startRun(mode);
  ctx.state.side = 0;
  return showSelect(root, ctx);
}

/**
 * @param {HTMLElement} root
 * @param {{state: ReturnType<typeof createSelectState>,
 *          onPreviewFighter?: (data:object, costume:number) => void,
 *          onStartMatch: () => void, onMainMenu: () => void}} ctx
 */
export function showSelect(root, ctx) {
  const st = ctx.state;
  const all = Roster.all();
  const rebuild = () => showSelect(root, ctx);
  const d = all[st.sel[st.side]];
  if (ctx.onPreviewFighter) ctx.onPreviewFighter(d, st.costume[st.side]);

  const cycleCostume = (dir) => {
    const avail = Game.availableCostumes(d);
    let idx = avail.indexOf(st.costume[st.side]);
    idx = (idx + dir + avail.length) % avail.length;
    st.costume[st.side] = avail[idx];
    rebuild();
  };
  const back = () => {
    if (st.side === 1) { st.side = 0; rebuild(); } else ctx.onMainMenu();
  };
  const confirm = () => {
    const needsP2 = Game.needsP2Choice();
    if (st.side === 0 && needsP2) {
      st.side = 1;
      if (st.sel[1] === st.sel[0] || !all[st.sel[1]].playable) {
        for (let i = 0; i < all.length; i++) {
          if (all[i].playable && i !== st.sel[0]) { st.sel[1] = i; break; }
        }
      }
      rebuild();
      return;
    }
    Game.p1Id = all[st.sel[0]].id;
    Game.p1Costume = st.costume[0];
    if (needsP2) {
      Game.p2Id = all[st.sel[1]].id;
      Game.p2Costume = st.costume[1];
      if (Game.p2Id === Game.p1Id && Game.p2Costume === Game.p1Costume) Game.p2Costume = 1;
    } else {
      Game.p2Id = Game.nextOpponent();
      Game.p2Costume = (Game.runStage + Game.runWins) % 2;
    }
    ctx.onStartMatch();
  };

  return mount(root, 'screen', 'scr-select', (host, layer) => {
    const portrait = layer.portrait;
    // portrait : le calque est réduit d'environ 0,54 sur un téléphone ; on garde au moins
    // 24 px virtuels (~13 px réels) pour les textes de la fiche
    const fs = (n) => (portrait ? Math.max(n, 24) : n);
    const vs = { x: layer.vw, y: layer.vh };
    // en portrait, colonne : en-tête, grille, espace (personnage), fiche, actions
    const col = portrait ? el('div', 'sel-col', host) : host;
    const head = el('div', 'sel-head', col);
    const top = title(st.side === 0 ? 'CHOIX DU COMBATTANT' : "CHOIX DE L'ADVERSAIRE", 40, YELLOW, head);
    const modeL = label(MODE_NAMES[Game.mode], head, 22, 'rgba(255,255,255,0.7)');
    // grille des combattants (2 colonnes)
    const grid = el('div', 'sel-grid', col);
    all.forEach((fd, i) => {
      const b = el('button', 'c-btn sel-fighter', grid, fd.displayName + (fd.playable ? '' : '  · à venir'));
      b.type = 'button';
      if (i === st.sel[st.side]) b.classList.add('on');
      b.disabled = !fd.playable;
      if (!fd.playable) b.title = fd.unlockHint;
      b.addEventListener('click', () => {
        click();
        st.sel[st.side] = i;
        st.costume[st.side] = 0;
        rebuild();
      });
    });
    if (portrait) el('div', 'sel-gap', col);
    // fiche du combattant
    const card = panel(col, 'sel-card');
    const v = el('div', 'c-vbox', card);
    title(d.displayName.toUpperCase(), 40, YELLOW, v);
    label(`« ${d.epithet} » — ${d.style}`, v, fs(19), 'rgb(255,217,102)', 'wrap');
    label(d.description, v, fs(17), null, 'wrap');
    for (const k of Object.keys(d.statDisplay)) {
      const n = d.statDisplay[k];
      const h = el('div', 'c-hbox', v);
      label(capitalize(k), h, fs(17), null, 'sel-stat-name');
      label('■'.repeat(n) + '□'.repeat(5 - n), h, portrait ? 28 : 22, cssColor(YELLOW));
    }
    const pw = label(`Pouvoir : ${d.power ? d.power.displayName : ''}\nTransformation : ${d.transformName}\nFinition : ${d.finisherName}`,
      v, fs(17), cssColor(lightened(d.auraColor, 0.4)), 'pre');
    pw.style.whiteSpace = 'pre-line';
    if (d.power && d.power.counterHint) label(`Parade : ${d.power.counterHint}`, v, fs(15), 'rgba(255,255,255,0.65)', 'wrap');
    // tenue
    const avail = Game.availableCostumes(d);
    const cbox = el('div', 'c-hbox sel-costume', v);
    const prev = el('button', 'c-btn c-small', cbox, '◀');
    const cl = label(d.costume(st.costume[st.side]).name || 'Tenue', cbox, 22, null, 'sel-costume-name');
    const next = el('button', 'c-btn c-small', cbox, '▶');
    prev.type = next.type = 'button';
    prev.addEventListener('click', () => cycleCostume(-1));
    next.addEventListener('click', () => cycleCostume(1));
    void cl;
    const locked = d.costumes.length - avail.length;
    if (locked > 0) label(`${locked} tenue(s) à débloquer (gagnez le tournoi)`, v, fs(14), portrait ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.5)');
    // difficulté + arène + actions
    const bottom = el('div', 'c-hbox sel-bottom', col);
    button('Retour', back, 160, bottom);
    optionButton(DIFFICULTY_NAMES.map((n) => `IA : ${n}`), Settings.difficulty, (i) => {
      Settings.difficulty = i;
      Settings.save();
    }, 220, bottom);
    optionButton(Game.ARENAS.map((a) => ({ text: a.name + (a.available ? '' : ' (bientôt)'), disabled: !a.available })), 0,
      (i) => { Game.arenaId = Game.ARENAS[i].id; }, 330, bottom);
    const needsP2 = Game.needsP2Choice();
    const go = button(st.side === 0 && needsP2 ? "Choisir l'adversaire ▶" : 'COMBATTRE !', confirm, 300, bottom);
    go.classList.add('c-accent');

    if (!portrait) {
      // positions de main.gd
      place(top, 40, 18);
      place(modeL, 44, 74);
      place(grid, 40, 112);
      place(card, vs.x - 470, 84);
      card.style.width = '440px';
      // la fiche ne doit pas passer sous la barre d'actions
      card.style.maxHeight = `${vs.y - 86 - 84 - 14}px`;
      place(bottom, 40, vs.y - 86);
    }
  });
}

// ================================================================== options
/**
 * @param {HTMLElement} root
 * @param {{onBack: () => void, onQualityChanged?: (q:number) => void}} ctx
 */
export function showOptions(root, ctx) {
  const save = () => Settings.save();
  return mount(root, 'screen', 'scr-options', (host, layer) => {
    const p = panel(host, 'opt-panel');
    const scroll = el('div', 'opt-scroll', p);
    if (layer.portrait) {
      place(p, 20, 24);
      p.style.width = `${layer.vw - 40}px`;
    } else {
      place(p, 40, 24);
      scroll.style.width = '720px';
    }
    // Écart avec main.gd : « Retour » est sorti de la zone qui défile (sinon hors écran
    // à l'ouverture en 1280 x 720) ; la zone défilante raccourcit d'autant (54 + 12 px).
    scroll.style.height = `${layer.vh - 70 - 66}px`;
    scroll.style.maxHeight = `${layer.vh - 70 - 66}px`;
    const v = el('div', 'c-vbox opt-vbox', scroll);
    title('OPTIONS', 48, YELLOW, v);
    optionButton(QUALITY_NAMES.map((n) => `Graphismes : ${n}`), Settings.quality, (i) => {
      Settings.quality = i;
      Settings.apply();
      save();
      // Godot : _free_stage() puis _show_options() (la scène de fond est reconstruite)
      if (ctx.onQualityChanged) ctx.onQualityChanged(i);
      showOptions(root, ctx);
    }, 0, v);
    const check = (text, val, cb) => checkButton(text, val, (on) => { cb(on); save(); }, v);
    check("Économie d'énergie (30 FPS)", Settings.ecoMode, (on) => { Settings.ecoMode = on; Settings.apply(); });
    check('Résolution interne adaptative', Settings.adaptiveResolution, (on) => { Settings.adaptiveResolution = on; });
    check('Afficher les FPS', Settings.showFps, (on) => { Settings.showFps = on; });
    check('Afficher hitboxes / hurtboxes', Settings.showHitboxes, (on) => { Settings.showHitboxes = on; });
    check('Forcer les commandes tactiles', Settings.forceTouch, (on) => { Settings.forceTouch = on; });
    check('Vibrations', Settings.vibration, (on) => { Settings.vibration = on; });
    slider('Opacité des commandes', Settings.touchOpacity, 0.2, 1.0, (x) => { Settings.touchOpacity = x; }, v);
    slider('Taille des commandes', Settings.touchScale, 0.7, 1.4, (x) => { Settings.touchScale = x; }, v);
    slider('Volume général', Settings.masterVolume, 0.0, 1.0, (x) => { Settings.masterVolume = x; Settings.applyAudio(); }, v);
    slider('Musique', Settings.musicVolume, 0.0, 1.0, (x) => { Settings.musicVolume = x; Settings.applyAudio(); }, v);
    slider('Effets sonores', Settings.sfxVolume, 0.0, 1.0, (x) => { Settings.sfxVolume = x; Settings.applyAudio(); }, v);
    const backBtn = button('Retour', () => { save(); ctx.onBack(); }, 360, p);
    backBtn.classList.add('opt-back');
    // indice de défilement : bas de la liste estompé tant qu'il reste des réglages cachés
    const hint = () => scroll.classList.toggle('more', scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 4);
    scroll.addEventListener('scroll', hint, { passive: true });
    requestAnimationFrame(hint);
  });
}

// ================================================================== pause
/** Guide des commandes (_controls_text de main.gd). */
export function controlsText() {
  return `COMMANDES
Joystick : déplacement (haut/bas = pas de côté)
POING : enchaînement Direct → Crochet → Uppercut
PIED : Coup de pied → Pied retourné (projette)
Avant + POING / PIED : coups lourds
PRISE : Body Slam   •   Direction + PRISE : Projection
PRISE sur adversaire au sol : tombé (1, 2, 3)
PRISE pendant une prise adverse : dégagement
GARDE (maintenir) : blocage
GARDE au moment de l'impact : CONTRE (parade)
ESQUIVE : pas de côté invulnérable → contre-attaque
SAUT puis POING / PIED : attaques aériennes
MYSTIQUE : pouvoir (coût + recharge)
TRANSFO (jauge pleine) puis ULTIME : charge ultime
  → sur adversaire faible : TECHNIQUE DE FINITION

Clavier : ZQSD/WASD, J poing, K pied, L prise,
I/Maj garde, U esquive, Espace saut, O mystique,
P transfo/ultime, Échap pause, F3 hitboxes`;
}

/**
 * Menu pause, superposé au HUD (emplacement 'pause').
 * @param {HTMLElement} root
 * @param {{match: object, onResume: () => void, onRestart: () => void, onQuit: () => void}} ctx
 */
export function showPause(root, ctx) {
  const m = ctx.match;
  return mount(root, 'pause', 'scr-pause', (host, layer) => {
    el('div', 'c-shade', host).style.background = 'rgba(0,0,0,0.6)';
    const h = el('div', 'pause-h', host);
    // Écart avec main.gd (60, 50) : le contenu passe sous les jauges du HUD et le bouton
    // pause (bas à ~150 px), sinon « PAUSE » recouvre la barre de vie et le guide le chrono.
    place(h, layer.portrait ? 30 : 60, layer.portrait ? 150 : 156);
    h.style.width = `${layer.vw - (layer.portrait ? 60 : 120)}px`;
    const v = el('div', 'c-vbox pause-vbox', h);
    title('PAUSE', 56, YELLOW, v);
    button('Reprendre', () => ctx.onResume(), 360, v);
    button('Recommencer', () => ctx.onRestart(), 360, v);
    if (m && m.training) {
      const ai = m.ais ? m.ais[1] : null;
      optionButton(['Mannequin : IA', 'Mannequin : immobile', 'Mannequin : garde', 'Mannequin : esquive'],
        ai ? ai.dummyMode : 0, (i) => m.setDummyMode(i), 360, v);
      checkButton('Énergie mystique infinie', m.fighters[0].infiniteEnergy, (on) => { m.fighters[0].infiniteEnergy = on; }, v);
      checkButton('Afficher hitboxes / hurtboxes', Settings.showHitboxes, (on) => { Settings.showHitboxes = on; }, v);
    }
    checkButton("Économie d'énergie (30 FPS)", Settings.ecoMode, (on) => {
      Settings.ecoMode = on;
      Settings.apply();
      Settings.save();
    }, v);
    button('Quitter le combat', () => ctx.onQuit(), 360, v);
    const guide = panel(h, 'pause-guide');
    label(controlsText(), guide, 17, null, 'pre');
  });
}

/** Ferme le menu pause (_close_pause). */
export function closePause(root) {
  clearScreen(root, 'pause');
}

// ================================================================== résultats
/**
 * @param {HTMLElement} root
 * @param {{result: object, nextLabel: string, unlocked: string[],
 *          onNext: () => void, onRematch: () => void, onMainMenu: () => void}} ctx
 * Les boutons appellent Game.prepareNext() / Game.prepareRematch() avant le rappel.
 */
export function showResults(root, ctx) {
  const r = ctx.result;
  const p1 = Roster.byId(r.p1);
  const p2 = Roster.byId(r.p2);
  return mount(root, 'screen', 'scr-results', (host) => {
    el('div', 'c-shade', host).style.background = 'rgba(0,0,0,0.55)';
    const center = el('div', 'res-center', host);
    const p = panel(center, 'res-panel');
    const v = el('div', 'c-vbox res-vbox', p);
    const won = r.p1Won;
    title(won ? 'VICTOIRE !' : 'DÉFAITE', 64, won ? YELLOW : [0.9, 0.3, 0.3], v);
    const s = r.stats;
    const txt = `${p1.displayName} ${r.wins[0]} – ${r.wins[1]} ${p2.displayName}\n\n`
      + `Coups portés : ${s.hits[0]}   •   Dégâts : ${s.damage[0].toFixed(0)}\n`
      + `Combo max : ${s.maxCombo[0]}   •   Contres : ${s.parries[0]}   •   Prises : ${s.grabs[0]}   •   Pouvoirs : ${s.powers[0]}`;
    label(txt, v, 22, null, 'pre');
    if (Game.isTournamentChampion(r)) title('CHAMPION DE KINSHASA !', 36, YELLOW, v);
    if (Game.mode === Mode.SURVIVAL) label(`Série : ${Game.runWins} victoire(s)   •   Record : ${Game.stats.survival_best}`, v);
    for (const u of ctx.unlocked || []) label(`Débloqué : ${u}`, v, 22, cssColor(YELLOW));
    const h = el('div', 'c-hbox res-actions', v);
    if (ctx.nextLabel && won) {
      button(`Suivant : ${ctx.nextLabel}`, () => { Game.prepareNext(); ctx.onNext(); }, 330, h);
    } else {
      button('Revanche', () => { Game.prepareRematch(); ctx.onRematch(); }, 220, h);
    }
    button('Menu principal', () => ctx.onMainMenu(), 260, h);
  });
}
