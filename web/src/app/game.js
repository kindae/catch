// État global : configuration du combat, modes de jeu, progression et déblocages.
// Port de scripts/autoload/game.gd + logique de progression de main.gd
// (_on_match_finished, boutons « Suivant » / « Revanche », _confirm_select).
// Sauvegarde dans localStorage (au lieu de user://progress.cfg). Utilisable dans Node.
import { Roster } from '../data/roster.js';
import { ARENAS } from '../data/arenas.js';
import { Settings } from './settings.js';
import { Profile } from './profile.js';

/** Version affichée dans le menu principal (à garder alignée avec package.json). */
export const VERSION = '0.4.0';

export const Mode = Object.freeze({ QUICK: 0, TRAINING: 1, TOURNAMENT: 2, SURVIVAL: 3, CAREER: 4 });

export const MODE_NAMES = Object.freeze({
  [Mode.QUICK]: 'Combat rapide', [Mode.TRAINING]: 'Entraînement', [Mode.TOURNAMENT]: 'Tournoi',
  [Mode.SURVIVAL]: 'Survie', [Mode.CAREER]: 'Carrière',
});

/** Étapes du tournoi après chaque victoire (main.gd). */
const TOURNAMENT_STAGES = ['Quart de finale', 'Demi-finale', 'Finale'];

const SAVE_KEY = 'catch243.progress';

function storage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

class GameState {
  constructor() {
    this.Mode = Mode;
    this.MODE_NAMES = MODE_NAMES;
    this.ARENAS = ARENAS;

    this.mode = Mode.QUICK;
    this.p1Id = 'mokonzi';
    this.p2Id = 'nkosi';
    this.p1Costume = 0;
    this.p2Costume = 0;
    this.arenaId = 'kinshasa_ring';
    this.roundsToWin = 2;

    // Progression de session (tournoi / survie)
    this.runStage = 0;
    this.runWins = 0;
    this.carryHpRatio = 1.0;

    // Progression sauvegardée
    /** @type {Record<string, boolean>} */
    this.unlocks = {};
    this.stats = { fights: 0, wins: 0, survival_best: 0, tournaments: 0 };

    /** Résultat du dernier combat (lu par l'écran de résultats). */
    this.lastResult = null;

    this.loadProgress();
  }

  isUnlocked(key) {
    return !key || this.unlocks[key] === true;
  }

  /** Débloque `key` ; renvoie true si c'est nouveau. */
  unlock(key) {
    if (this.unlocks[key]) return false;
    this.unlocks[key] = true;
    this.saveProgress();
    return true;
  }

  /** Clé d'achat d'une tenue de boutique (Profile.owned). */
  static costumeItem(data, i) { return `costume:${data.id}:${i}`; }

  /** Tenue disponible : débloquée en jouant, ou achetée à la boutique. */
  costumeAvailable(data, i) {
    const key = data.costumes[i].unlock || '';
    if (key === 'shop') return Profile.owns(GameState.costumeItem(data, i));
    return this.isUnlocked(key);
  }

  /** Indices des tenues disponibles pour un combattant. */
  availableCostumes(data) {
    const out = [];
    for (let i = 0; i < data.costumes.length; i++) {
      if (this.costumeAvailable(data, i)) out.push(i);
    }
    return out;
  }

  difficultyForRun() {
    const c = (v) => Math.max(0, Math.min(3, v));
    switch (this.mode) {
      case Mode.TOURNAMENT: return c(Settings.difficulty + this.runStage - 1);
      case Mode.SURVIVAL: return c(Settings.difficulty + Math.trunc(this.runWins / 3));
    }
    return Settings.difficulty;
  }

  startRun(m) {
    this.mode = m;
    this.runStage = 0;
    this.runWins = 0;
    this.carryHpRatio = 1.0;
  }

  /** Adversaire suivant dans un tournoi / survie (alterne les combattants jouables). */
  nextOpponent() {
    const pool = Roster.playable();
    let candidates = pool.filter((f) => f.id !== this.p1Id);
    if (candidates.length === 0) candidates = pool;
    return candidates[(this.runStage + this.runWins) % candidates.length].id;
  }

  /** Le joueur choisit aussi son adversaire (combat rapide, entraînement). */
  needsP2Choice() {
    return this.mode === Mode.QUICK || this.mode === Mode.TRAINING;
  }

  /** Manches gagnantes du mode courant (_start_match : 1 en survie, 2 sinon). */
  roundsForMode() {
    this.roundsToWin = this.mode === Mode.SURVIVAL ? 1 : 2;
    return this.roundsToWin;
  }

  /**
   * Paramètres d'un nouveau Match pour la configuration courante (fusion de _start_match
   * et de Match.setup) : à compléter par l'intégration (inputProvider, headless…).
   */
  matchOptions() {
    const training = this.mode === Mode.TRAINING;
    return {
      p1: Roster.byId(this.p1Id),
      p2: Roster.byId(this.p2Id),
      p1Costume: this.p1Costume,
      p2Costume: this.p2Costume,
      ai2Level: this.difficultyForRun(),
      training,
      roundsToWin: this.roundsForMode(),
      carryHpRatio: this.carryHpRatio,
      survival: this.mode === Mode.SURVIVAL,
    };
  }

  /**
   * Fin d'un combat (port de _on_match_finished) : statistiques, étapes du tournoi,
   * série de survie, déblocages, sauvegarde.
   * @param {object} r résultat de Match (p1Won, wins, stats…)
   * @param {number} p1HpRatio vie restante du joueur 1 (0..1) pour la survie
   * @returns {{nextLabel: string, unlocked: string[]}|null} null en entraînement
   */
  recordMatchResult(r, p1HpRatio = 1) {
    if (this.mode === Mode.TRAINING) return null;
    this.stats.fights += 1;
    if (r.p1Won) this.stats.wins += 1;
    const unlocked = [];
    let nextLabel = '';
    if (this.mode === Mode.TOURNAMENT) {
      if (r.p1Won) {
        this.runStage += 1;
        if (this.runStage >= 3) {
          this.stats.tournaments += 1;
          if (this.unlock('tournament_win')) unlocked.push('Tenues de champion pour tous les combattants');
        } else {
          nextLabel = TOURNAMENT_STAGES[this.runStage];
        }
      }
    } else if (this.mode === Mode.SURVIVAL) {
      if (r.p1Won) {
        this.runWins += 1;
        this.carryHpRatio = Math.min(1.0, p1HpRatio + 0.3);
        nextLabel = `Adversaire ${this.runWins + 1}`;
      }
      this.stats.survival_best = Math.max(this.stats.survival_best, this.runWins);
    }
    this.saveProgress();
    this.lastResult = r;
    return { nextLabel, unlocked };
  }

  /** Tournoi gagné (affiche « CHAMPION DE KINSHASA ! »). */
  isTournamentChampion(r) {
    return this.mode === Mode.TOURNAMENT && r.p1Won && this.runStage >= 3;
  }

  /** Bouton « Suivant » des résultats : prochain adversaire de la série. */
  prepareNext() {
    this.p2Id = this.nextOpponent();
    this.p2Costume = (this.runStage + this.runWins) % 2;
  }

  /** Bouton « Revanche » : recommence la série (sauf combat rapide). */
  prepareRematch() {
    if (this.mode !== Mode.QUICK) {
      this.startRun(this.mode);
      this.p2Id = this.nextOpponent();
    }
  }

  saveProgress() {
    const st = storage();
    if (!st) return;
    try {
      st.setItem(SAVE_KEY, JSON.stringify({ unlocks: this.unlocks, stats: this.stats }));
    } catch {
      // stockage indisponible : la progression reste en mémoire pour la session
    }
  }

  loadProgress() {
    const st = storage();
    if (!st) return;
    let o = null;
    try {
      o = JSON.parse(st.getItem(SAVE_KEY) || 'null');
    } catch {
      o = null;
    }
    if (!o || typeof o !== 'object') return;
    if (o.unlocks && typeof o.unlocks === 'object') this.unlocks = { ...o.unlocks };
    if (o.stats && typeof o.stats === 'object') {
      for (const k of Object.keys(o.stats)) {
        if (typeof o.stats[k] === 'number') this.stats[k] = o.stats[k];
      }
    }
  }
}

/** Instance unique (autoload Game de Godot). */
export const Game = new GameState();
