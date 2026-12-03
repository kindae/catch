// Profil du joueur : pseudo, avatar, pièces gagnées en combat et achats de la boutique.
//
// « Connexion » LOCALE : le jeu n'a pas encore de serveur (pas d'hébergement), le profil est
// donc enregistré sur l'appareil (localStorage, comme la progression de game.js). L'interface
// est prête pour un vrai compte plus tard : seules load()/save() changeraient.
// Module pur (utilisable dans Node) : testé dans tests/unit/profile.test.mjs.
import { Emitter } from '../core/events.js';

const SAVE_KEY = 'catch243.profile';

/** Couleurs d'avatar proposées (pastille avec l'initiale du pseudo). */
export const AVATARS = Object.freeze([
  { id: 'jaune', color: '#f7d61a', ink: '#14101c' },
  { id: 'rouge', color: '#d10f17', ink: '#ffffff' },
  { id: 'bleu', color: '#0080f2', ink: '#ffffff' },
  { id: 'vert', color: '#19a34a', ink: '#ffffff' },
  { id: 'violet', color: '#8b3fd9', ink: '#ffffff' },
  { id: 'orange', color: '#f08a1c', ink: '#14101c' },
]);

/** Récompenses en pièces (pas de monnaie réelle : uniquement gagnées en jouant). */
export const REWARDS = Object.freeze({
  win: 100,            // combat gagné
  loss: 30,            // combat perdu (on gagne toujours un peu)
  perfect: 50,         // victoire sans perdre de manche
  tournament: 400,     // tournoi remporté
  survivalPerWin: 20,  // par adversaire battu en survie
  firstProfile: 250,   // cadeau de bienvenue
});

export const NAME_MAX = 16;

/** Nettoie un pseudo : espaces réduits, caractères de contrôle retirés, 2 à 16 caractères. */
export function sanitizeName(raw) {
  const s = String(raw ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  return s.slice(0, NAME_MAX);
}

export function isValidName(raw) {
  return sanitizeName(raw).length >= 2;
}

function storage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

class ProfileStore {
  constructor() {
    /** 'changed' à chaque modification (pièces, achat, pseudo). */
    this.events = new Emitter();
    this.reset();
    this.load();
  }

  reset() {
    this.name = '';
    this.avatar = 0;
    this.guest = true;
    this.coins = 0;
    /** Articles achetés : { [itemId]: true }. */
    this.owned = {};
    this.created = false;
  }

  /** Vrai si le joueur a déjà choisi : profil créé ou « jouer en invité ». */
  get chosen() { return this.created; }

  get displayName() { return this.name || 'Invité'; }

  get initial() { return (this.name || 'I').charAt(0).toUpperCase(); }

  avatarStyle() { return AVATARS[Math.max(0, Math.min(AVATARS.length - 1, this.avatar | 0))]; }

  /**
   * Crée (ou renomme) le profil local. Le cadeau de bienvenue n'est donné qu'une fois.
   * @returns {boolean} false si le pseudo est invalide
   */
  create(name, avatar = 0) {
    if (!isValidName(name)) return false;
    const first = this.guest;
    this.name = sanitizeName(name);
    this.avatar = Math.max(0, Math.min(AVATARS.length - 1, avatar | 0));
    if (first && !this.owned.__welcome) {
      this.coins += REWARDS.firstProfile;
      this.owned.__welcome = true;
    }
    this.guest = false;
    this.created = true;
    this.save();
    return true;
  }

  /** Jouer sans profil : les pièces sont tout de même conservées sur l'appareil. */
  playAsGuest() {
    this.created = true;
    this.save();
  }

  addCoins(n) {
    const v = Math.max(0, Math.floor(n));
    if (!v) return 0;
    this.coins += v;
    this.save();
    return v;
  }

  owns(itemId) { return this.owned[itemId] === true; }

  /**
   * Achète un article.
   * @returns {'ok'|'owned'|'coins'} résultat
   */
  buy(itemId, price) {
    if (this.owns(itemId)) return 'owned';
    if (this.coins < price) return 'coins';
    this.coins -= price;
    this.owned[itemId] = true;
    this.save();
    return 'ok';
  }

  /**
   * Pièces gagnées pour un combat terminé.
   * @param {{p1Won: boolean, wins?: number[]}} r résultat du Match
   * @param {{tournamentWon?: boolean, survivalWins?: number, training?: boolean}} [ctx]
   * @returns {{total: number, lines: {text: string, coins: number}[]}}
   */
  static rewardFor(r, ctx = {}) {
    const lines = [];
    if (ctx.training) return { total: 0, lines };
    if (r.p1Won) {
      lines.push({ text: 'Victoire', coins: REWARDS.win });
      if (r.wins && r.wins[1] === 0) lines.push({ text: 'Sans perdre une manche', coins: REWARDS.perfect });
    } else {
      lines.push({ text: 'Combat disputé', coins: REWARDS.loss });
    }
    if (ctx.tournamentWon) lines.push({ text: 'Tournoi remporté', coins: REWARDS.tournament });
    if (ctx.survivalWins) lines.push({ text: `Survie : ${ctx.survivalWins} adversaire(s)`, coins: REWARDS.survivalPerWin * ctx.survivalWins });
    let total = 0;
    for (const l of lines) total += l.coins;
    return { total, lines };
  }

  save() {
    const st = storage();
    if (st) {
      try {
        st.setItem(SAVE_KEY, JSON.stringify({ name: this.name, avatar: this.avatar, guest: this.guest,
          coins: this.coins, owned: this.owned, created: this.created }));
      } catch { /* stockage plein ou interdit */ }
    }
    this.events.emit('changed', this);
  }

  load() {
    const st = storage();
    if (!st) return;
    let o = null;
    try { o = JSON.parse(st.getItem(SAVE_KEY) || 'null'); } catch { o = null; }
    if (!o || typeof o !== 'object') return;
    if (typeof o.name === 'string') this.name = sanitizeName(o.name);
    if (Number.isInteger(o.avatar)) this.avatar = Math.max(0, Math.min(AVATARS.length - 1, o.avatar));
    if (typeof o.guest === 'boolean') this.guest = o.guest;
    if (Number.isFinite(o.coins)) this.coins = Math.max(0, Math.floor(o.coins));
    if (o.owned && typeof o.owned === 'object') {
      for (const k of Object.keys(o.owned)) if (o.owned[k] === true) this.owned[k] = true;
    }
    if (typeof o.created === 'boolean') this.created = o.created;
  }
}

export { ProfileStore };

/** Instance unique. */
export const Profile = new ProfileStore();
