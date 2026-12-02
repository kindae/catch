// Fiches des combattants : statistiques, apparence, coups, pouvoir mystique,
// transformation, ultime, entrée et victoire.
// Port de scripts/data/fighter_data.gd et de scripts/fighters/{mokonzi,nkosi,upcoming}.gd.
// Ajouter un combattant = écrire une fonction create…() ici et l'enregistrer dans roster.js.
import { baseMoves, defaultCostumes, PowerData, PowerKind } from './moves.js';

/** Corps partagé par tous les combattants (mannequin CC0, chemin relatif à la page). */
export const MANNEQUIN_PATH = 'assets/ual_mannequin.glb';

export class FighterData {
  constructor(o = {}) {
    this.id = '';
    this.displayName = '';
    this.epithet = '';
    this.description = '';
    this.style = '';
    this.playable = true;
    this.unlockHint = '';

    // --- Statistiques ---
    this.maxHp = 100.0;
    this.maxStamina = 100.0;
    this.walkSpeed = 2.6;
    this.backSpeed = 2.2;
    this.sideSpeed = 2.1;
    this.powerMult = 1.0;
    this.defenseMult = 1.0;
    this.jumpVelocity = 6.6;
    /** Valeurs 0..5 pour l'écran de sélection. */
    this.statDisplay = { puissance: 3, vitesse: 3, 'défense': 3, mystique: 3 };

    // --- Apparence ---
    /** Modèle importé (squelette humanoïde). Vide = pas de modèle dédié. */
    this.modelScenePath = '';
    this.height = 1.0;
    this.bulk = 1.0;
    this.skinColor = [0.36, 0.22, 0.14];
    this.costumes = [];
    this.mask = false;
    this.headband = true;
    this.hairStyle = 0;
    this.beard = false;
    this.necklace = true;
    this.raffiaSkirt = false;
    this.shoulderPads = false;
    this.paintColor = [0.95, 0.92, 0.85];
    this.paintPattern = 1;
    this.eyeColor = [0.15, 0.1, 0.08];

    // --- Coups ---
    /** @type {Record<string, import('./moves.js').MoveData>} */
    this.moves = {};

    // --- Mystique ---
    /** @type {PowerData|null} */
    this.power = null;
    this.transformName = '';
    this.transformFrames = 720;
    this.transformDamageMult = 1.25;
    this.transformSpeedMult = 1.2;
    this.auraColor = [1.0, 0.6, 0.1];
    this.transformEyeColor = [1.0, 0.85, 0.2];
    this.ultimateName = '';
    this.ultimateDamage = 34.0;
    this.finisherName = '';

    // --- Présentation ---
    this.introAnim = 'intro_flex';
    this.victoryAnim = 'victory_arms';
    this.introLine = '';
    Object.assign(this, o);
  }

  /** Tenue n° i (bornée), ou objet vide s'il n'y en a aucune. */
  costume(i) {
    if (this.costumes.length === 0) return {};
    return this.costumes[Math.min(Math.max(i, 0), this.costumes.length - 1)];
  }

  /** Coup par identifiant (undefined s'il n'existe pas). */
  move(id) { return this.moves[id]; }
}

// =================================================================== Mokonzi
/** Mokonzi — « Le Chef du Ring ». Puissant et équilibré. */
export function createMokonzi() {
  const d = new FighterData({
    id: 'mokonzi',
    displayName: 'Mokonzi',
    epithet: 'Le Chef du Ring',
    style: 'Puissant et équilibré',
    description: 'Colosse de Kinshasa, il frappe lourd et protège son quartier. Son Onde de choc fend le tapis.',
    maxHp: 110.0,
    walkSpeed: 2.45,
    backSpeed: 2.05,
    sideSpeed: 2.0,
    powerMult: 1.12,
    defenseMult: 0.92,
    statDisplay: { puissance: 5, vitesse: 3, 'défense': 4, mystique: 3 },
    modelScenePath: MANNEQUIN_PATH,
    height: 1.04,
    bulk: 1.18,
    skinColor: [0.27, 0.16, 0.1],
    costumes: defaultCostumes([0.8, 0.07, 0.09], [0.97, 0.84, 0.1], [0.75, 0.06, 0.08], [0.97, 0.84, 0.1]),
    headband: true,
    hairStyle: 1,
    beard: true,
    necklace: true,
    shoulderPads: true,
    paintColor: [0.95, 0.93, 0.86],
    paintPattern: 1,
  });
  d.moves = baseMoves();
  d.moves.heavy.displayName = 'Marteau de Kin';
  d.moves.heavy.damage = 17.0;
  d.moves.uppercut.damage = 12.0;
  d.moves.jab.startup = 7;
  d.power = new PowerData({
    id: 'onde_de_choc',
    displayName: 'Onde de choc',
    kind: PowerKind.SHOCKWAVE,
    energyCost: 25.0,
    cooldown: 240,
    startup: 16,
    recovery: 24,
    damage: 13.0,
    speed: 8.5,
    rangeM: 7.5,
    width: 0.6,
    color: [1.0, 0.5, 0.08],
    counterHint: 'Rampe au sol : sautez ou esquivez sur le côté. Blocable (dégâts réduits).',
  });
  d.transformName = 'Couronne de Feu';
  d.auraColor = [1.0, 0.45, 0.05];
  d.transformEyeColor = [1.0, 0.8, 0.15];
  d.ultimateName = 'Colère du Mokonzi';
  d.ultimateDamage = 36.0;
  d.finisherName = 'Le Trône de Kinshasa';
  d.introAnim = 'intro_flex';
  d.victoryAnim = 'victory_chief';
  d.introLine = "Ici, c'est mon quartier !";
  return d;
}

// =================================================================== Nkosi
/** Nkosi — « L'Éclair de Matonge ». Rapide et agile. */
export function createNkosi() {
  const d = new FighterData({
    id: 'nkosi',
    displayName: 'Nkosi',
    epithet: "L'Éclair de Matonge",
    style: 'Rapide et agile',
    description: "Danseur devenu catcheur, il enchaîne les coups et lance des éclairs d'énergie.",
    maxHp: 92.0,
    walkSpeed: 3.0,
    backSpeed: 2.6,
    sideSpeed: 2.6,
    powerMult: 0.95,
    defenseMult: 1.05,
    jumpVelocity: 7.2,
    statDisplay: { puissance: 3, vitesse: 5, 'défense': 2, mystique: 4 },
    modelScenePath: MANNEQUIN_PATH,
    height: 0.98,
    bulk: 0.9,
    skinColor: [0.42, 0.26, 0.16],
    costumes: defaultCostumes([0.05, 0.5, 0.92], [0.97, 0.84, 0.1], [0.95, 0.95, 0.98], [0.8, 0.07, 0.09]),
    mask: true,
    headband: false,
    hairStyle: 2,
    necklace: true,
    paintColor: [0.98, 0.85, 0.2],
    paintPattern: 2,
  });
  d.moves = baseMoves();
  for (const k of ['jab', 'cross', 'kick_mid']) {
    d.moves[k].startup -= 1;
    d.moves[k].recovery -= 2;
  }
  d.moves.spin_kick.displayName = 'Tornade de Matonge';
  d.moves.spin_kick.startup = 12;
  d.power = new PowerData({
    id: 'eclair',
    displayName: 'Éclair mystique',
    kind: PowerKind.ORB,
    energyCost: 20.0,
    cooldown: 200,
    startup: 13,
    recovery: 20,
    damage: 10.0,
    speed: 12.0,
    rangeM: 9.0,
    width: 0.35,
    color: [0.35, 0.75, 1.0],
    counterHint: 'Projectile à hauteur de poitrine : esquive latérale ou blocage.',
  });
  d.transformName = "Esprit de l'Orage";
  d.auraColor = [0.3, 0.7, 1.0];
  d.transformEyeColor = [0.7, 0.95, 1.0];
  d.ultimateName = 'Mille Éclairs';
  d.ultimateDamage = 32.0;
  d.finisherName = 'Orage sur le Fleuve';
  d.introAnim = 'intro_dance';
  d.victoryAnim = 'victory_sky';
  d.introLine = 'Trop rapide pour toi !';
  return d;
}

// =================================================================== à venir
/** Fiche d'un combattant prévu (verrouillé dans l'écran de sélection). */
function upcoming(id, name, epithet, style, desc, stats, powerName, kind, color, transform, finisher) {
  const d = new FighterData({
    id, displayName: name, epithet, style, description: desc, statDisplay: stats,
    playable: false, unlockHint: 'En développement',
  });
  d.moves = baseMoves();
  d.power = new PowerData({
    id: powerName.toLowerCase(), displayName: powerName, kind, color, implemented: false,
  });
  d.auraColor = color;
  d.transformName = transform;
  d.finisherName = finisher;
  return d;
}

/** Combattants prévus (fiches prêtes, modèles et animations à produire). */
export function createUpcoming() {
  return [
    upcoming('kimbangu', 'Kimbangu', 'Gardien des Ancêtres', 'Énergie mystique',
      "Guerrier fictif qui canalise l'énergie mystique de la forêt et invoque un esprit protecteur.",
      { puissance: 3, vitesse: 3, 'défense': 3, mystique: 5 }, "Invocation de l'Esprit", PowerKind.SPIRIT,
      [0.6, 1.0, 0.5], 'Souffle des Ancêtres', 'Le Cercle Sacré'),
    upcoming('mamba', 'Mamba', 'Le Serpent de Ndjili', 'Attaques rapides',
      'Spécialiste des attaques éclair et des enchaînements venimeux.',
      { puissance: 2, vitesse: 5, 'défense': 2, mystique: 3 }, "Venin d'énergie", PowerKind.POWER_UP,
      [0.4, 1.0, 0.3], 'Mue du Mamba', 'Morsure Finale'),
    upcoming('nzambe_ya_ring', 'Nzambe ya Ring', 'La Montagne', 'Lourd et résistant',
      'Poids lourd quasi immobile, il encaisse tout et protège avec un bouclier mystique.',
      { puissance: 5, vitesse: 1, 'défense': 5, mystique: 2 }, 'Bouclier mystique', PowerKind.SHIELD,
      [0.9, 0.85, 0.6], 'Peau de Pierre', 'Tremblement de Terre'),
    upcoming('fantome_de_kin', 'Fantôme de Kin', "L'Insaisissable", 'Esquives et illusions',
      'Ombre des nuits de Kinshasa, il crée des illusions et disparaît au dernier moment.',
      { puissance: 2, vitesse: 4, 'défense': 3, mystique: 5 }, 'Illusions', PowerKind.ILLUSION,
      [0.75, 0.6, 1.0], 'Voile de Brume', 'Disparition'),
    upcoming('tonnerre_du_congo', 'Tonnerre du Congo', 'La Foudre du Fleuve', 'Attaques électriques',
      "Ses poings chargés d'électricité grondent comme l'orage au-dessus du fleuve.",
      { puissance: 4, vitesse: 3, 'défense': 3, mystique: 4 }, 'Rayon de foudre', PowerKind.BEAM,
      [0.95, 0.95, 0.3], "Cœur d'Orage", 'Le Grand Tonnerre'),
    upcoming('leopard_noir', 'Léopard Noir', 'Le Chasseur', 'Agressif et acrobatique',
      'Acrobate redoutable, il bondit et frappe depuis les cordes.',
      { puissance: 4, vitesse: 4, 'défense': 2, mystique: 3 }, "Bond de l'ombre", PowerKind.TELEPORT,
      [1.0, 0.3, 0.2], 'Instinct du Fauve', 'Griffe de Minuit'),
  ];
}
