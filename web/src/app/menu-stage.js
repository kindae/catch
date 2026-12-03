// Scène de menu : l'arène, un combattant de prévisualisation et une caméra qui dérive
// lentement. Port de _ensure_stage / _process de scripts/main.gd et de
// scripts/ui/preview_actor.gd.
import * as THREE from 'three';
import { get as getAnim } from '../render/anim-lib.js';
import { FighterView } from '../render/fighter-view.js';

/**
 * Acteur de prévisualisation : expose les mêmes champs qu'un Fighter pour que FighterView
 * l'affiche sans logique de combat (preview_actor.gd).
 */
export class PreviewActor {
  constructor() {
    this.position = { x: 0.6, y: 0, z: 0 };
    this.rotY = (205 * Math.PI) / 180;
    this.anim = 'idle';
    this.animFrame = 0;
    this.animMarks = null;
    this.animFrozen = true;
    this.transformed = false;
    this._queue = [];
  }

  play(a) {
    this.anim = a;
    this.animFrame = 0;
  }

  /** Joue l'animation de présentation puis enchaîne sur la garde (show_fighter). */
  start(data) {
    this.play(data.introAnim);
    this._queue = ['idle'];
  }

  update(dt) {
    this.animFrame += dt * 60.0;
    const info = getAnim(this.anim);
    if (!info.loop && this.animFrame > info.length + 20 && this._queue.length > 0) this.play(this._queue.shift());
  }
}

export class MenuStage {
  /**
   * @param {THREE.Scene} scene scène qui contient déjà l'arène
   * @param {object} assets résultat de loadAssets()
   * @param {object} profile profil graphique
   * @param {number} aspect rapport largeur / hauteur
   */
  constructor(scene, assets, profile, aspect) {
    this.scene = scene;
    this.assets = assets;
    this.profile = profile;
    this.actor = new PreviewActor();
    /** @type {FighterView|null} */
    this.view = null;
    this._shown = '';
    this.camera = new THREE.PerspectiveCamera(45, aspect, 0.05, 200);
    this.camera.name = 'StageCamera';
    this._angle = 0;
    this._target = new THREE.Vector3(0.6, 1.15, 0);
    this._look = new THREE.Vector3();
    /** Portrait (absent de Godot) : combattant centré, sous le menu. */
    this._portrait = aspect < 1;
    /**
     * Cadrage : 'select' (combattant à gauche du centre, comme Godot) ou 'right' (accueil,
     * boutique : combattant dans le tiers droit, libre à côté de la colonne de boutons).
     * Le décalage du regard glisse doucement d'un cadrage à l'autre.
     */
    this._framing = 'select';
    this._lookOff = 0.55;
    this._lookY = 0.9;
    this.camera.fov = this._portrait ? 60 : 45;
    this.camera.updateProjectionMatrix();
    this.update(0);
  }

  /**
   * Affiche un combattant (show_fighter). Un appel identique au précédent (même combattant,
   * même tenue) ne recrée pas la vue : l'écran de sélection se reconstruit aussi quand la
   * fenêtre change de taille.
   */
  showFighter(data, costume) {
    const key = `${data.id}:${costume}`;
    if (key === this._shown && this.view) return;
    this._shown = key;
    if (this.view) this.view.dispose();
    this.view = new FighterView(this.actor, data, costume, this.assets, this.profile);
    this.scene.add(this.view.object3d);
    this.actor.start(data);
  }

  /** Change de cadrage ('select' | 'right'). */
  setFraming(mode) {
    this._framing = mode;
  }

  /** @param {number} dt secondes */
  update(dt) {
    // regard décalé : + = combattant à gauche de l'image, - = combattant à droite
    const want = this._framing === 'right' ? -0.95 : 0.55;
    this._lookOff += (want - this._lookOff) * Math.min(1, dt * 4);
    // portrait : sélection = combattant en bas (sous la grille) ; accueil / boutique =
    // combattant au milieu, dans la zone libre entre le logo et les boutons du bas
    const wantY = this._framing === 'right' ? -0.3 : 0.9;
    this._lookY += (wantY - this._lookY) * Math.min(1, dt * 4);
    this.actor.update(dt);
    if (this.view) this.view.update(dt, 1);
    // caméra : légère dérive circulaire autour du combattant
    this._angle += dt * 0.12;
    const a = this._angle;
    const t = this._target;
    this.camera.position.set(t.x + Math.sin(a) * 0.6 - 0.9, t.y + 0.25, t.z + 3.4 + Math.cos(a) * 0.3);
    // portrait : champ vertical élargi (60°) et regard plus haut : le combattant, en entier,
    // occupe la moitié basse de l'écran, sous les boutons
    if (this._portrait) this.camera.lookAt(this._look.set(t.x, t.y + this._lookY, t.z));
    else this.camera.lookAt(this._look.set(t.x + this._lookOff, t.y, t.z));
    this.camera.updateMatrixWorld();
  }

  resize(w, h) {
    this.camera.aspect = w / Math.max(1, h);
    this._portrait = this.camera.aspect < 1;
    this.camera.fov = this._portrait ? 60 : 45;
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    if (this.view) this.view.dispose();
    this.view = null;
    this._shown = '';
  }
}
