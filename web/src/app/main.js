// Point d'entrée : chargement, navigation entre écrans (menu, sélection, options, combat,
// résultats), scène de menu (arène + combattant de prévisualisation), pause (Échap, bouton,
// manette, arrière-plan), bouton Retour, résolution adaptative. Port de scripts/main.gd.
//
// Paramètres d'URL (tests et banc d'essai) :
//   autostart=quick|training|tournament|survival  lance directement un combat
//   p1=mokonzi  p2=nkosi  costume1=0  costume2=0    combattants et tenues
//   ai1=<niveau>   joueur 1 piloté par l'IA (absent = joueur humain)
//   ai2=<niveau>   niveau de l'IA adverse (défaut : difficulté du mode)
//   rounds=N       manches gagnantes (banc : 99)      seed=N  graine des IA
//   quality=0..3   profil graphique (non sauvegardé)  touch=1 commandes tactiles forcées
//   fps=1          compteur d'images                  bench  résolution adaptative coupée
import '../ui/styles.css';
import * as THREE from 'three';
import { Profiler } from '../perf/profiler.js';
import { Roster } from '../data/roster.js';
import { Fighter } from '../logic/fighter.js';
import { Match } from '../logic/match.js';
import { hasAnim } from '../render/anim-lib.js';
import { loadAssets } from '../render/assets.js';
import { getKit } from '../render/character/kit.js';
import { prewarmKit } from '../render/character/skinned-body.js';
import { createRenderer } from '../render/renderer.js';
import { KinshasaArena } from '../render/arena-kinshasa.js';
import { Sfx } from '../audio/sfx.js';
import { Hud } from '../ui/hud.js';
import { TouchControls } from '../ui/touch.js';
import { PlayerInput } from '../ui/input.js';
import { showHome, showLogin, showShop } from '../ui/home.js';
import { Profile, ProfileStore } from './profile.js';
import {
  showSelect, goSelect, showOptions, showPause, closePause, showResults,
  clearScreen, createSelectState, setUiSound,
} from '../ui/menus.js';
import { Settings } from './settings.js';
import { Game, Mode } from './game.js';
import { GameLoop } from './loop.js';
import { AutoQuality, pixelRatioFor } from './auto-quality.js';
import { Presenter } from './presenter.js';
import { MenuStage } from './menu-stage.js';

const params = new URLSearchParams(location.search);

/** Attend que le navigateur ait affiché l'image courante (progression visible). */
const nextPaint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/** Astuces de l'écran de chargement. */
const TIPS = [
  'Astuce : près de l\'adversaire, PRISE déclenche une projection.',
  'Astuce : la GARDE au bon moment déclenche un contre.',
  'Astuce : la jauge MYSTIQUE pleine permet la transformation.',
  'Astuce : ESQUIVE sur le côté pour contourner une attaque lourde.',
  'Astuce : gagne des pièces en combat et habille ton catcheur à la boutique.',
];
/**
 * Diagnostic du banc d'essai : `off=budget,prewarm,…` coupe une correction pour mesurer son
 * effet isolément (budget = budget de pixels + qualité auto ; prewarm = préparation au
 * chargement). Sans paramètre : toutes les corrections actives.
 */
const OFF = new Set((params.get('off') || '').split(',').filter(Boolean));
const MODES = { quick: Mode.QUICK, training: Mode.TRAINING, tournament: Mode.TOURNAMENT, survival: Mode.SURVIVAL };

/** Niveau d'IA lu dans l'URL (null si absent ou invalide). */
function aiParam(name) {
  if (!params.has(name)) return null;
  const v = Number(params.get(name));
  return Number.isFinite(v) ? Math.max(0, Math.min(3, Math.trunc(v))) : null;
}

class App {
  constructor() {
    this.canvas = document.getElementById('game');
    this.root = document.getElementById('ui');
    this.screen = 'loading';
    this.assets = null;
    this.R = null;
    this.scene = new THREE.Scene();
    this.arena = null;
    /** @type {MenuStage|null} */
    this.stage = null;
    /** @type {Match|null} */
    this.match = null;
    /** @type {Presenter|null} */
    this.presenter = null;
    this.hud = null;
    this.touch = null;
    this.paused = false;
    this.selectState = createSelectState();
    /** Réglages supplémentaires du combat lancé par l'URL (gardés pour Recommencer). */
    this.matchExtra = {};
    this._results = null;       // résultats en attente (minuterie de 1,2 s)
    /** Qualité automatique (CORRECTION n°2) : échelle appliquée au budget de pixels du niveau. */
    this.autoQuality = new AutoQuality({ enabled: Settings.adaptiveResolution });
    this.sfx = new Sfx();
    this.input = new PlayerInput();
    this.input.enabled = false;
    this.loop = new GameLoop({
      tick: () => this._tick(),
      frame: (dt, realDt, alpha) => this._frame(dt, realDt, alpha),
      timeScale: () => (this.match ? this.match.timeScale : 1),
      ticking: () => this.match !== null,
      afterFrame: (workMs, realDt) => this._autoQuality(workMs, realDt),
    }, { mobile: Settings.mobile, mode: Settings.ecoMode ? 'eco' : 'auto' });
  }

  // ================================================================= démarrage
  async boot() {
    this._applyUrlSettings();
    this.autoQuality.enabled = Settings.adaptiveResolution;   // coupée par ?bench
    this._bootStep(0.12, 'Préparation du ring…');
    const tip = document.getElementById('boot-tip');
    if (tip) {
      let k = Math.floor(Math.random() * TIPS.length);
      tip.textContent = TIPS[k];
      this._tipTimer = setInterval(() => { k = (k + 1) % TIPS.length; tip.textContent = TIPS[k]; }, 4000);
    }
    const size = this._size();
    this.R = createRenderer(this.canvas, Settings.profile(), { updateStyle: false, width: size.w, height: size.h });
    this._applyResolution();
    // les animations absentes sont remplacées par « stand » (has_anim de Godot)
    Fighter.hasAnim = hasAnim;
    this._bootStep(0.18, 'Téléchargement des combattants…');
    this.assets = await loadAssets({
      onProgress: (f) => this._bootStep(0.18 + 0.55 * f, `Téléchargement des combattants… ${Math.round(f * 100)} %`),
    });
    this._bootStep(0.78, 'Préparation des animations…');
    await nextPaint();
    // CORRECTION n°3 : animations préparées pendant l'écran de chargement, pas au premier coup
    const tw = performance.now();
    if (!OFF.has('prewarm')) prewarmKit(getKit(this.assets.mannequin));
    this.prewarmMs = { kit: performance.now() - tw };
    this._bootStep(0.88, 'Construction de l\'arène…');
    await nextPaint();
    this._buildArena();
    this._wireSettings();
    this._wireInput();
    this._wireAudio();
    this._wireWindow();
    this._hideLoading();
    this.loop.setEco(Settings.ecoMode);
    this.loop.start();
    const auto = params.get('autostart');
    if (auto && auto in MODES) this.startBench({ mode: auto });
    else if (params.get('screen') === 'shop') this.showShop();
    else if (params.get('screen') === 'login' || !Profile.chosen) this.showLogin(!Profile.chosen || params.has('first'));
    else this.showMainMenu();
  }

  _applyUrlSettings() {
    let changed = false;
    if (params.has('quality')) {
      const q = Number(params.get('quality'));
      if (Number.isFinite(q)) { Settings.quality = Math.max(0, Math.min(3, Math.trunc(q))); changed = true; }
    }
    if (params.get('touch') === '1') Settings.forceTouch = true;
    if (params.get('fps') === '1') Settings.showFps = true;
    // --benchmark de Godot : résolution adaptative coupée pour des mesures stables
    // (aq=1 : banc avec la qualité automatique active, comportement réel du jeu)
    if (params.has('bench')) Settings.adaptiveResolution = params.get('aq') === '1';
    if (changed) Settings.apply();
  }

  _size() {
    return { w: Math.max(1, window.innerWidth), h: Math.max(1, window.innerHeight) };
  }

  /** Écran de chargement (index.html) : progression réelle des étapes du démarrage. */
  _bootStep(fraction, text) {
    const fill = document.getElementById('boot-fill');
    const status = document.getElementById('boot-status');
    if (fill) fill.style.transform = `scaleX(${Math.max(0.04, Math.min(1, fraction)).toFixed(3)})`;
    if (status && text) status.textContent = text;
  }

  _hideLoading() {
    this._bootStep(1, 'Prêt !');
    const boot = document.getElementById('boot');
    if (!boot) return;
    // fondu (opacity) puis retrait du DOM : rien n'est dessiné derrière un écran opaque
    boot.classList.add('done');
    setTimeout(() => boot.remove(), 400);
    clearInterval(this._tipTimer);
  }

  _buildArena() {
    if (this.arena) this.arena.dispose();
    this.arena = new KinshasaArena(Settings.profile());
    this.scene.add(this.arena.object3d);
  }

  // ================================================================= branchements
  _wireSettings() {
    Settings.events.on('changed', () => {
      this.loop.setEco(Settings.ecoMode);
      if (this.R.profile.tier !== Settings.profile().tier) {
        // nouveau profil : rendu, arène et scène de menu reconstruits (_free_stage de Godot)
        this.R.setProfile(Settings.profile());
        const hadStage = this.stage !== null;
        this._freeStage();
        this._buildArena();
        if (hadStage) this._ensureStage();
      }
      this.autoQuality.enabled = Settings.adaptiveResolution;
      this._applyResolution();
      this._applyVolumes();
    });
    Settings.events.on('audio', () => this._applyVolumes());
  }

  _wireInput() {
    this.input.events.on('pause', () => this._togglePause());
  }

  _wireAudio() {
    this._applyVolumes();
    setUiSound(() => this.sfx.play('ui', 0.0));
    // l'AudioContext ne peut naître que d'un geste de l'utilisateur
    const unlock = () => this.sfx.init();
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    window.addEventListener('touchend', unlock, true);
  }

  _applyVolumes() {
    this.sfx.setVolumes({ master: Settings.masterVolume, music: Settings.musicVolume, sfx: Settings.sfxVolume });
  }

  _wireWindow() {
    window.addEventListener('resize', () => this._resize());
    // économie : pause automatique en arrière-plan, son coupé (NOTIFICATION_APPLICATION_PAUSED)
    const away = () => {
      if (this.match && !this.paused) this.openPause();
      this.sfx.suspend();
    };
    const back = () => this.sfx.resume();
    document.addEventListener('visibilitychange', () => (document.hidden ? away() : back()));
    window.addEventListener('blur', away);
    window.addEventListener('focus', back);
    // bouton Retour (Android / navigateur) : NOTIFICATION_WM_GO_BACK_REQUEST
    // Application Capacitor : le plugin App (@capacitor/app, exposé par le pont natif sous
    // window.Capacitor.Plugins.App) reçoit le bouton Retour ; sur l'accueil, il ferme
    // l'application comme get_tree().quit(). Le WebView ne navigue alors plus dans l'historique.
    const capApp = typeof window !== 'undefined' ? window.Capacitor?.Plugins?.App : null;
    if (capApp && typeof capApp.addListener === 'function') {
      capApp.addListener('backButton', () => {
        if (!this.match && this.screen === 'main') capApp.exitApp();
        else this.goBack();
      });
      return;
    }
    document.addEventListener('backbutton', (e) => { e.preventDefault(); this.goBack(); });
    try {
      history.pushState({ c243: true }, '');
      window.addEventListener('popstate', () => {
        if (!this.match && this.screen === 'main') {
          history.back();     // accueil : on quitte la page (get_tree().quit())
          return;
        }
        this.goBack();
        history.pushState({ c243: true }, '');
      });
    } catch { /* historique indisponible (bac à sable) */ }
  }

  _resize() {
    const { w, h } = this._size();
    this.R.resize(w, h);
    this._applyResolution();
    this._pauseFrameDrawn = false;     // un redimensionnement vide le canevas
    if (this.stage) this.stage.resize(w, h);
    if (this.presenter) this.presenter.resize(w, h);
  }

  /** Bouton Retour : pause en combat, accueil ailleurs. */
  goBack() {
    if (this.match) {
      if (this.paused) this.closePause();
      else this.openPause();
    } else if (this.screen !== 'main') {
      this.showMainMenu();
    }
  }

  // ================================================================= scène de menu
  _ensureStage() {
    if (this.stage) return;
    const { w, h } = this._size();
    this.stage = new MenuStage(this.scene, this.assets, Settings.profile(), w / h);
    this.stage.showFighter(Roster.playable()[0], 0);
    this.arena.setExcitement(0.3);   // valeur par défaut du shader de foule
    this.sfx.playCrowd(true);
    this.sfx.playMusic(true);
  }

  _freeStage() {
    if (!this.stage) return;
    this.stage.dispose();
    this.stage = null;
  }

  // ================================================================= écrans
  showMainMenu() {
    this._ensureStage();
    this.stage.setFraming('right');
    this.screen = 'main';
    showHome(this.root, {
      onMode: (m) => this.goSelect(m),
      onOptions: () => this.showOptions(),
      onShop: () => this.showShop(),
      onProfile: () => this.showLogin(false),
    });
  }

  /** Profil local (« connexion ») : au premier lancement, puis depuis la pastille de profil. */
  showLogin(firstRun) {
    this._ensureStage();
    this.stage.setFraming('right');
    this.screen = 'login';
    showLogin(this.root, { firstRun, onDone: () => this.showMainMenu() });
  }

  /** Boutique : tenues achetées avec les pièces gagnées en combat, essayées sur le ring. */
  showShop() {
    this._ensureStage();
    this.stage.setFraming('right');
    this.screen = 'shop';
    this._shopState = this._shopState || { fighter: 0, costume: 0 };
    showShop(this.root, {
      state: this._shopState,
      onPreview: (d, c) => this.stage.showFighter(d, c),
      onBack: () => this.showMainMenu(),
    });
  }

  _selectCtx() {
    return {
      state: this.selectState,
      onPreviewFighter: (d, c) => { this._ensureStage(); this.stage.setFraming('select'); this.stage.showFighter(d, c); },
      onStartMatch: () => { this.matchExtra = {}; this.startMatch(); },
      onMainMenu: () => this.showMainMenu(),
    };
  }

  goSelect(mode) {
    this._ensureStage();
    this.screen = 'select';
    goSelect(this.root, mode, this._selectCtx());
  }

  showSelect() {
    this._ensureStage();
    this.screen = 'select';
    showSelect(this.root, this._selectCtx());
  }

  showOptions() {
    this.screen = 'options';
    showOptions(this.root, {
      onBack: () => this.showMainMenu(),
      // le changement de profil reconstruit la scène dans le gestionnaire 'changed'
      onQualityChanged: () => {},
    });
    this._ensureStage();
  }

  // ================================================================= combat
  /**
   * Lance un combat selon Game (_start_match).
   * @param {{ai1Level?: number|null, ai2Level?: number|null, rounds?: number, seed?: number}} [extra]
   */
  startMatch(extra = this.matchExtra) {
    this.matchExtra = extra;
    clearScreen(this.root);
    this._freeStage();
    this._endMatch();
    const o = Game.matchOptions();
    const ai2 = extra.ai2Level ?? o.ai2Level;
    const match = new Match({
      p1: o.p1, p2: o.p2,
      ai1Level: extra.ai1Level ?? null,
      ai2Level: ai2,
      training: o.training,
      roundsToWin: o.roundsToWin,
      carryHpRatio: o.survival ? o.carryHpRatio : 1,
      survival: o.survival,
      inputProvider: (i) => (i === 0 ? this.input.next() : null),
      skipProvider: () => this.input.consumeSkip(),
      seed: extra.seed,
    });
    if (extra.rounds) match.roundsToWin = extra.rounds;
    this.match = match;
    this.hud = new Hud(this.root, match);
    this.hud.onPause = () => this.openPause();
    if (Settings.touchEnabled() && !match.aiVsAi) {
      this.touch = new TouchControls(this.root, { fighter: match.fighters[0] });
    }
    const { w, h } = this._size();
    this.presenter = new Presenter({
      match, scene: this.scene, assets: this.assets, profile: Settings.profile(),
      costumes: [o.p1Costume, o.p2Costume], arena: this.arena, hud: this.hud, sfx: this.sfx, aspect: w / h,
    });
    this.input.camera = this.presenter.camera;
    this.input.touch = this.touch;
    this.input.enabled = true;
    this.input.reset();
    match.events.on('finished', (r) => this._onMatchFinished(r));
    if (OFF.has('light')) this.presenter.vfx.setKeepImpactLight(true);
    this._prewarmShaders(this.presenter.camera);
    this.presenter.startAudio();
    this.loop.resetAccumulator();
    this.screen = 'match';
  }

  /**
   * Lance directement un combat (paramètres d'URL, banc d'essai).
   * @param {{mode?: string, p1?: string, p2?: string, costume1?: number, costume2?: number,
   *          ai1?: number|null, ai2?: number|null, rounds?: number, seed?: number}} [opts]
   */
  startBench(opts = {}) {
    const get = (k) => (opts[k] !== undefined ? opts[k] : params.get(k));
    const mode = MODES[get('mode') ?? params.get('autostart')] ?? Mode.QUICK;
    Game.startRun(mode);
    const id = (v, def) => (v && Roster.byId(v) ? v : def);
    Game.p1Id = id(get('p1'), 'mokonzi');
    Game.p2Id = id(get('p2'), 'nkosi');
    Game.p1Costume = Number(get('costume1') ?? 0) || 0;
    Game.p2Costume = Number(get('costume2') ?? 0) || 0;
    if (Game.p1Id === Game.p2Id && Game.p1Costume === Game.p2Costume) Game.p2Costume = 1;
    const num = (v) => (v === null || v === undefined || v === '' ? undefined : Number(v));
    const lvl = (v) => (v === undefined || !Number.isFinite(v) ? null : Math.max(0, Math.min(3, Math.trunc(v))));
    const ai1 = opts.ai1 !== undefined ? lvl(num(opts.ai1)) : aiParam('ai1');
    const ai2 = opts.ai2 !== undefined ? lvl(num(opts.ai2)) : aiParam('ai2');
    const rounds = num(get('rounds'));
    const seed = num(get('seed'));
    this.startMatch({
      ai1Level: ai1,
      ai2Level: ai2 ?? undefined,
      rounds: Number.isFinite(rounds) && rounds > 0 ? Math.trunc(rounds) : undefined,
      seed: Number.isFinite(seed) ? seed >>> 0 : undefined,
    });
  }

  _endMatch() {
    this._results = null;
    if (this.paused) this.closePause();
    this.paused = false;
    this.loop.paused = false;
    if (this.presenter) this.presenter.dispose();
    this.presenter = null;
    if (this.hud) this.hud.dispose();
    this.hud = null;
    if (this.touch) this.touch.dispose();
    this.touch = null;
    this.match = null;
    this.input.enabled = false;
    this.input.camera = null;
    this.input.touch = null;
    this.input.reset();
  }

  _onMatchFinished(r) {
    const res = Game.recordMatchResult(r, this.match.fighters[0].hpRatio());
    if (!res) return;       // entraînement : jamais de résultats
    // pièces gagnées (boutique) : versées tout de suite, affichées sur l'écran de résultats
    res.reward = ProfileStore.rewardFor(r, {
      tournamentWon: Game.isTournamentChampion(r),
      survivalWins: Game.mode === Mode.SURVIVAL && r.p1Won ? 1 : 0,
    });
    Profile.addCoins(res.reward.total);
    // await get_tree().create_timer(1.2).timeout
    this._results = { t: 1.2, r, res };
  }

  _showResults({ r, res }) {
    this.screen = 'results';
    // les commandes tactiles capturent les pointeurs : masquées sous l'écran de résultats
    if (this.touch) this.touch.visible = false;
    const again = () => { this._endMatch(); this.startMatch(); };
    showResults(this.root, {
      result: r,
      nextLabel: res.nextLabel,
      unlocked: res.unlocked,
      reward: res.reward,
      onNext: again,
      onRematch: again,
      onMainMenu: () => { this._endMatch(); this.showMainMenu(); },
    });
  }

  // ================================================================= pause
  _togglePause() {
    if (!this.match) return;
    if (this.paused) this.closePause();
    else this.openPause();
  }

  openPause() {
    if (this.paused || !this.match) return;
    this.paused = true;
    this.loop.paused = true;
    this.input.enabled = false;
    this.input.reset();
    if (this.touch) this.touch.visible = false;
    this._screenBeforePause = this.screen;
    this.screen = 'pause';
    showPause(this.root, {
      match: this.match,
      onResume: () => this.closePause(),
      onRestart: () => { this._endMatch(); this.startMatch(); },
      onQuit: () => { this._endMatch(); this.showMainMenu(); },
    });
  }

  closePause() {
    closePause(this.root);
    if (!this.paused) return;
    this.paused = false;
    this.loop.paused = false;
    this.screen = this._screenBeforePause || 'match';
    if (this.match) {
      this.input.enabled = this.screen === 'match';
      this.input.reset();
      if (this.touch) this.touch.visible = this.screen === 'match';
    }
  }

  /**
   * CORRECTION n°3 : compile TOUS les shaders de la scène avant la première image du combat.
   * renderer.compile() ignore les objets invisibles : les effets cachés au repos (étincelles,
   * explosions, coque d'aura, projectiles) étaient donc compilés au premier coup, en plein
   * combat (à-coup de plusieurs dizaines de ms sur téléphone). On les rend visibles le temps
   * de la compilation.
   */
  _prewarmShaders(camera) {
    if (OFF.has('prewarm')) return;
    const t0 = performance.now();
    const hidden = [];
    this.scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    try {
      this.R.compile(this.scene, camera);        // tout visible : variante AVEC lumière d'impact
    } finally {
      for (let i = 0; i < hidden.length; i++) hidden[i].visible = false;
    }
    // variante SANS lumière d'impact pour les effets (la lumière n'est allumée qu'à l'impact)
    const shown = [];
    this.scene.traverse((o) => { if (!o.visible && !o.isLight) { shown.push(o); o.visible = true; } });
    try {
      this.R.compile(this.scene, camera);
    } finally {
      for (let i = 0; i < shown.length; i++) shown[i].visible = false;
    }
    if (this.prewarmMs) this.prewarmMs.shaders = performance.now() - t0;
  }

  // ================================================================= boucle
  _tick() {
    this.match.step();
    // le combat a pu être quitté pendant le pas (rappel d'événement)
    if (this.presenter) this.presenter.afterTick();
  }

  _frame(dt, realDt, alpha) {
    const R = this.R;
    if (this.match && this.presenter) {
      if (!this.paused) {
        this.presenter.frame(dt, realDt, alpha);
        if (this.touch) this.touch.update();
      } else {
        // Start de la manette referme la pause
        this.input.pollGamepad();
      }
      if (this._results) {
        // la minuterie de Godot tourne aussi en pause (process_always)
        this._results.t -= this.paused ? realDt : dt;
        if (this._results.t <= 0) {
          const pending = this._results;
          this._results = null;
          this._showResults(pending);
        }
      }
      // CORRECTION n°5 : en pause, le monde est figé derrière le menu ; on le dessine une fois
      // puis on garde l'image (le navigateur réaffiche le dernier tampon présenté).
      if (!this.paused || !this._pauseFrameDrawn || OFF.has('pausedraw')) {
        R.render(this.scene, this.presenter.camera);
        this._pauseFrameDrawn = this.paused;
      }
    } else if (this.stage) {
      this.stage.update(dt);
      this.arena.update(dt);
      R.render(this.scene, this.stage.camera);
    }
  }

  /**
   * Densité de rendu = budget de pixels du niveau (CORRECTION n°2).
   * La version de départ calculait devicePixelRatio x échelle : 7 Mpx sur un écran 1080p à
   * densité 2, 2,5 Mpx sur un téléphone à densité 3. Ici on garde la densité native tant
   * qu'on reste sous le plafond du niveau (image nette), sinon on la réduit juste assez.
   */
  _applyResolution() {
    const { w, h } = this._size();
    const dpr = window.devicePixelRatio || 1;
    const r = OFF.has('budget') ? dpr * Settings.profile().scale   // version de départ
      : pixelRatioFor(w, h, dpr, Settings.quality, this.autoQuality.scale);
    Settings.currentScale = r / dpr;     // affiché par le compteur d'images
    if (Math.abs(r - this.R.pixelRatio) > 1e-3) { this.R.setPixelRatio(r); this._pauseFrameDrawn = false; }
  }

  /**
   * Qualité automatique : ne baisse la résolution que si le DESSIN est le goulot (image en
   * retard alors que notre JavaScript n'a pris qu'une partie du budget) ; vise la cadence
   * choisie par le régulateur. Remplace l'ancienne résolution adaptative, qui baissait la
   * résolution même quand le calcul JavaScript était en cause.
   */
  _autoQuality(workMs, realDt) {
    const aq = this.autoQuality;
    // dessin en cause et résolution encore réductible : la cadence attend la qualité auto
    this.loop.pacer.holdLoadIncrease = aq.enabled && !!this.match && aq.scale > aq.minScale
      && workMs < this.loop.targetMs * 0.75;
    if (this.paused || !this.match) return;
    if (this.autoQuality.report(realDt * 1000, workMs, this.loop.targetMs)) this._applyResolution();
  }
}

const app = new App();

window.__catch243 = {
  profiler: Profiler,
  get match() { return app.match; },
  game: Game,
  settings: Settings,
  profile: Profile,
  settingsApply: () => Settings.apply(),
  get screen() { return app.screen; },
  /** Caméra active (le pilote du banc convertit ses directions à travers elle). */
  get camera() { return app.presenter ? app.presenter.camera : (app.stage ? app.stage.camera : null); },
  get loop() { return app.loop; },
  get presenter() { return app.presenter; },
  app,
  startBench: (opts) => app.startBench(opts),
  renderInfo: () => (app.R ? {
    pixelRatio: app.R.pixelRatio, width: app.R.width, height: app.R.height,
    calls: app.R.renderer.info.render.calls, triangles: app.R.renderer.info.render.triangles,
  } : null),
};

app.boot().catch((err) => {
  console.error(err);
  const el = document.createElement('div');
  const boot = document.getElementById('boot');
  const status = document.getElementById('boot-status');
  if (boot && status) {
    boot.classList.add('boot-error');
    status.textContent = `Erreur de chargement : ${err && err.message ? err.message : err}`;
  } else {
    el.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;color:#ff6b5e;font:700 20px system-ui;padding:24px;text-align:center';
    el.textContent = `Erreur de chargement : ${err && err.message ? err.message : err}`;
    document.body.appendChild(el);
  }
});
