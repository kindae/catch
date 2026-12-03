// Réglages : profils graphiques, FPS, économie d'énergie, volumes, commandes.
// Port de scripts/autoload/settings.gd. Sauvegarde dans localStorage (au lieu de
// user://settings.cfg). Module utilisable dans Node (sans localStorage ni navigator).
//
// Différences avec Godot :
//  - apply() n'agit pas directement sur le moteur : il émet 'changed' et chaque module
//    concerné (boucle, rendu, sons) relit les réglages. C'est l'équivalent du signal `changed`.
//  - Les volumes sont appliqués par le module audio (écoute de 'changed' / 'audio').
//  - La table des commandes (_setup_input_map) est dans ui/input.js.
import { Emitter } from '../core/events.js';
import { PROFILES, QUALITY_NAMES as Q_NAMES, Quality, defaultQuality } from '../render/quality.js';

export { Quality };
export const QUALITY_NAMES = Q_NAMES;
export const DIFFICULTY_NAMES = Object.freeze(['Facile', 'Normal', 'Difficile', 'Maître']);

const STORAGE_KEY = 'catch243.settings';

/** Clés sauvegardées (même liste que settings.gd, en camelCase). */
const SAVED_KEYS = ['quality', 'ecoMode', 'adaptiveResolution', 'showFps', 'showHitboxes', 'difficulty',
  'masterVolume', 'musicVolume', 'sfxVolume', 'touchOpacity', 'touchScale', 'forceTouch', 'vibration',
  'useSkinnedModels'];

function storage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;   // accès refusé (navigation privée stricte, iframe…)
  }
}

/** Appareil mobile (équivalent de OS.has_feature("mobile")). */
export function isMobileDevice() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  // iPadOS se présente comme un Mac : on le reconnaît à son écran tactile
  return /Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1;
}

/** Écran tactile présent (équivalent de DisplayServer.is_touchscreen_available()). */
export function hasTouchScreen() {
  if (typeof navigator === 'undefined') return false;
  return (navigator.maxTouchPoints || 0) > 0;
}

class SettingsStore {
  constructor() {
    /** 'changed' (après apply), 'audio' (volumes modifiés). */
    this.events = new Emitter();
    this.mobile = isMobileDevice();

    this.quality = defaultQuality(this.mobile);
    this.ecoMode = false;
    this.adaptiveResolution = true;
    this.showFps = false;
    this.showHitboxes = false;
    this.difficulty = 1;
    this.masterVolume = 0.85;
    this.musicVolume = 0.55;
    this.sfxVolume = 0.9;
    this.touchOpacity = 0.65;
    this.touchScale = 1.0;
    this.forceTouch = false;
    this.vibration = true;
    /**
     * Modèles 3D skinnés (CC0) au lieu des modèles procéduraux. Sauvegardé comme dans Godot,
     * mais le web n'a pas de corps procédural de repli : toujours le corps skinné
     * (écart documenté dans docs/PORT_SPEC.md).
     */
    this.useSkinnedModels = true;

    /** Échelle 3D courante (ajustée dynamiquement par la résolution adaptative). */
    this.currentScale = PROFILES[this.quality].scale;

    this.load();
    this.currentScale = this.profile().scale;
  }

  profile() {
    return PROFILES[Math.max(0, Math.min(PROFILES.length - 1, this.quality | 0))];
  }

  targetFps() {
    return this.ecoMode ? 30 : 60;
  }

  /** Applique les réglages (les modules abonnés à 'changed' relisent les valeurs). */
  apply() {
    this.currentScale = this.profile().scale;
    this.events.emit('changed', this);
  }

  /** Échelle de résolution 3D (bornée par le profil). */
  setRenderScale(s) {
    const p = this.profile();
    this.currentScale = Math.min(Math.max(s, p.minScale), p.scale);
    this.events.emit('scale', this.currentScale);
  }

  /** Signale un changement de volume (équivalent de _apply_audio). */
  applyAudio() {
    this.events.emit('audio', this);
  }

  save() {
    const st = storage();
    if (!st) return;
    const o = {};
    for (const k of SAVED_KEYS) o[k] = this[k];
    try {
      st.setItem(STORAGE_KEY, JSON.stringify(o));
    } catch {
      // stockage plein ou interdit : on ignore, comme un ConfigFile.save() en échec
    }
  }

  load() {
    const st = storage();
    if (!st) return;
    let o = null;
    try {
      o = JSON.parse(st.getItem(STORAGE_KEY) || 'null');
    } catch {
      o = null;
    }
    if (!o || typeof o !== 'object') return;
    // seules les clés connues, du bon type, sont reprises (comme `if k in self`)
    for (const k of SAVED_KEYS) {
      if (k in o && typeof o[k] === typeof this[k]) this[k] = o[k];
    }
  }

  touchEnabled() {
    return this.forceTouch || hasTouchScreen();
  }

  vibrate(ms) {
    if (this.vibration && this.mobile && typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(ms); } catch { /* non pris en charge */ }
    }
  }
}

/** Instance unique (autoload Settings de Godot). */
export const Settings = new SettingsStore();
