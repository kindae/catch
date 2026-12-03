// Écrans d'accueil refaits pour la version HTML5 : accueil, profil (« connexion » locale) et
// boutique. Ils se superposent au MONDE VIVANT (arène, foule, combattant qui bouge) avec des
// dégradés sombres pour la lisibilité. Deux mises en page : paysage (1280 x 720 virtuels) et
// portrait (720 x 1280 virtuels, pouces en bas de l'écran).
//
// Règles de performance (mesurées sur téléphone) :
//  - aucun flou d'arrière-plan (backdrop-filter) : il force un rendu supplémentaire de toute
//    la zone à chaque image sur la plupart des téléphones ;
//  - animations sur transform / opacity uniquement (pas de top/left/width animés), donc
//    traitées par le compositeur sans recalcul de mise en page ;
//  - l'écran est construit une fois ; seuls les changements d'état le reconstruisent.
import { Roster } from '../data/roster.js';
import { Game, Mode, VERSION } from '../app/game.js';
import { Profile, AVATARS, NAME_MAX, isValidName } from '../app/profile.js';
import { cssColor } from './hud.js';
import { el, mount, click, title, YELLOW } from './menus.js';

/** Bouton générique de l'accueil (classe CSS + son). */
function btn(parent, cls, text, cb) {
  const b = el('button', `h-btn ${cls}`.trim(), parent);
  b.type = 'button';
  if (text) el('span', 'h-btn-text', b, text);
  b.addEventListener('click', () => { click(); cb(); });
  return b;
}

/** Pastille d'avatar (cercle coloré + initiale). */
export function avatarBadge(parent, avatarIdx, initial, size = 56) {
  const a = AVATARS[avatarIdx] || AVATARS[0];
  const b = el('span', 'h-avatar', parent, initial);
  b.style.width = `${size}px`;
  b.style.height = `${size}px`;
  b.style.fontSize = `${Math.round(size * 0.46)}px`;
  b.style.background = a.color;
  b.style.color = a.ink;
  return b;
}

/** Compteur de pièces (pastille dorée + montant). */
function coinPill(parent) {
  const p = el('div', 'h-coins', parent);
  el('span', 'coin', p);
  el('span', 'h-coins-n', p, Profile.coins.toLocaleString('fr-FR'));
  return p;
}

/** Barre du haut : profil à gauche ; pièces, boutique et options à droite. */
function topBar(host, ctx, { shop = true } = {}) {
  const bar = el('div', 'h-top', host);
  const chip = el('button', 'h-chip', bar);
  chip.type = 'button';
  avatarBadge(chip, Profile.avatar, Profile.initial, 52);
  const who = el('span', 'h-chip-text', chip);
  el('span', 'h-chip-name', who, Profile.displayName);
  const st = Game.stats;
  el('span', 'h-chip-sub', who, Profile.guest ? 'Créer un profil' : `${st.wins} victoire${st.wins > 1 ? 's' : ''}`);
  chip.addEventListener('click', () => { click(); ctx.onProfile(); });
  el('div', 'h-top-gap', bar);
  coinPill(bar);
  if (shop) btn(bar, 'h-icon h-shop', 'Boutique', () => ctx.onShop());
  btn(bar, 'h-icon h-gear', 'Options', () => ctx.onOptions());
  return bar;
}

/** Logo : titre contouré + bande aux couleurs du drapeau. */
function logo(parent, size) {
  const l = el('div', 'h-logo', parent);
  title('CATCH 243', size, YELLOW, l);
  const sub = el('div', 'h-logo-sub', l);
  el('span', 'h-flag', sub);
  el('span', 'h-logo-tag', sub, 'LE CATCH CONGOLAIS');
  return l;
}

// ================================================================== accueil
/**
 * @param {HTMLElement} root
 * @param {{onMode:(m:number)=>void, onOptions:()=>void, onShop:()=>void, onProfile:()=>void,
 *          onQuit?:()=>void}} ctx
 */
export function showHome(root, ctx) {
  return mount(root, 'screen', 'scr-home', (host, layer) => {
    const portrait = layer.portrait;
    el('div', 'h-shade h-shade-a', host);
    el('div', 'h-shade h-shade-b', host);
    topBar(host, ctx);
    const main = el('div', 'h-main', host);
    logo(main, portrait ? 92 : 84);
    el('div', 'h-flex', main);
    const play = btn(main, 'h-play', '', () => ctx.onMode(Mode.QUICK));
    el('span', 'h-play-big', play, 'JOUER');
    el('span', 'h-play-sub', play, 'Combat rapide');
    const grid = el('div', 'h-modes', main);
    const card = (name, sub, cb, disabled = false) => {
      const c = btn(grid, 'h-mode', '', cb);
      el('span', 'h-mode-name', c, name);
      el('span', 'h-mode-sub', c, sub);
      if (disabled) c.disabled = true;
      return c;
    };
    const st = Game.stats;
    card('Entraînement', 'Combos et prises sans risque', () => ctx.onMode(Mode.TRAINING));
    card('Tournoi', st.tournaments ? `${st.tournaments} titre(s) de champion` : '3 combats pour le titre', () => ctx.onMode(Mode.TOURNAMENT));
    card('Survie', `Record : ${st.survival_best} adversaire(s)`, () => ctx.onMode(Mode.SURVIVAL));
    card('Carrière', 'Bientôt', () => {}, true);
    if (ctx.onQuit) btn(main, 'h-quit', 'Quitter', () => ctx.onQuit());
    el('div', 'h-foot', host, `v${VERSION}  •  Personnages : Quaternius (CC0)`);
    // entrée échelonnée (transform + opacity uniquement)
    let i = 0;
    for (const e of host.querySelectorAll('.h-top, .h-logo, .h-play, .h-mode')) e.style.setProperty('--i', String(i++));
  });
}

// ================================================================== profil (« connexion »)
/**
 * Création / modification du profil local.
 * @param {HTMLElement} root
 * @param {{firstRun?: boolean, onDone: () => void}} ctx
 */
export function showLogin(root, ctx) {
  let avatar = Profile.avatar;
  let name = Profile.name;
  return mount(root, 'screen', 'scr-login', (host) => {
    el('div', 'h-shade h-shade-full', host);
    const card = el('div', 'l-card', host);
    title(ctx.firstRun ? 'BIENVENUE AU RING' : 'TON PROFIL', 46, YELLOW, card);
    el('div', 'l-text', card, ctx.firstRun
      ? 'Choisis ton nom de catcheur. Ton profil, tes pièces et tes tenues restent sur cet appareil.'
      : 'Change ton nom ou ta couleur. Tes pièces et tes tenues sont conservées.');
    const preview = el('div', 'l-preview', card);
    const badge = avatarBadge(preview, avatar, (name || '?').charAt(0).toUpperCase(), 84);
    const field = el('label', 'l-field', preview);
    el('span', 'l-field-label', field, 'Nom de catcheur');
    const input = el('input', 'l-input', field);
    input.type = 'text';
    input.maxLength = NAME_MAX;
    input.placeholder = 'ex. Le Lion de Matonge';
    input.autocomplete = 'nickname';
    input.spellcheck = false;
    input.value = name;
    const swatches = el('div', 'l-swatches', card);
    const ok = btn(card, 'h-play l-ok', ctx.firstRun ? 'CRÉER MON PROFIL' : 'ENREGISTRER', () => {
      if (!isValidName(input.value)) return;
      Profile.create(input.value, avatar);
      ctx.onDone();
    });
    const refresh = () => {
      name = input.value;
      const a = AVATARS[avatar];
      badge.textContent = (name.trim() || '?').charAt(0).toUpperCase();
      badge.style.background = a.color;
      badge.style.color = a.ink;
      ok.disabled = !isValidName(name);
      for (const s of swatches.children) s.classList.toggle('on', Number(s.dataset.i) === avatar);
    };
    AVATARS.forEach((a, i) => {
      const s = el('button', 'l-swatch', swatches);
      s.type = 'button';
      s.dataset.i = String(i);
      s.style.background = a.color;
      s.setAttribute('aria-label', `Couleur ${a.id}`);
      s.addEventListener('click', () => { click(); avatar = i; refresh(); });
    });
    input.addEventListener('input', refresh);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !ok.disabled) ok.click(); });
    if (ctx.firstRun && Profile.guest) el('div', 'l-gift', card, `Cadeau de bienvenue : +250 pièces pour la boutique`);
    const row = el('div', 'l-row', card);
    if (ctx.firstRun) btn(row, 'l-guest', 'Jouer en invité', () => { Profile.playAsGuest(); ctx.onDone(); });
    else btn(row, 'l-guest', 'Retour', () => ctx.onDone());
    refresh();
  });
}

// ================================================================== boutique
/** Petites bandes de couleur représentant une tenue. */
function swatch(parent, c) {
  const s = el('span', 'b-swatch', parent);
  for (const k of ['trunks', 'trunks2', 'boots', 'accent']) {
    const b = el('span', null, s);
    b.style.background = cssColor(c[k] || [0.5, 0.5, 0.5]);
  }
  return s;
}

/**
 * @param {HTMLElement} root
 * @param {{state: {fighter: number, costume: number}, onPreview:(data:object, costume:number)=>void,
 *          onBack:()=>void, toast?: string}} ctx
 */
export function showShop(root, ctx) {
  const fighters = Roster.playable();
  const st = ctx.state;
  st.fighter = Math.max(0, Math.min(fighters.length - 1, st.fighter | 0));
  const d = fighters[st.fighter];
  if (st.costume >= d.costumes.length) st.costume = 0;
  ctx.onPreview(d, st.costume);
  const rebuild = (toast) => showShop(root, { ...ctx, toast });

  return mount(root, 'screen', 'scr-shop', (host, layer) => {
    el('div', 'h-shade h-shade-a', host);
    el('div', 'h-shade h-shade-b', host);
    const top = el('div', 'h-top', host);
    btn(top, 'h-icon h-back', 'Retour', () => ctx.onBack());
    title('BOUTIQUE', layer.portrait ? 54 : 50, YELLOW, top).classList.add('b-title');
    el('div', 'h-top-gap', top);
    coinPill(top);
    const side = el('div', 'b-side', host);
    const tabs = el('div', 'b-tabs', side);
    fighters.forEach((f, i) => {
      const t = btn(tabs, `b-tab${i === st.fighter ? ' on' : ''}`, f.displayName, () => { st.fighter = i; st.costume = 0; rebuild(); });
      t.setAttribute('aria-pressed', String(i === st.fighter));
    });
    const list = el('div', 'b-list', side);
    d.costumes.forEach((c, i) => {
      const item = Game.constructor.costumeItem(d, i);
      const owned = Game.costumeAvailable(d, i);
      const it = el('div', `b-item${i === st.costume ? ' on' : ''}${owned ? ' owned' : ''}`, list);
      const tryOn = () => { st.costume = i; rebuild(); };
      it.addEventListener('click', () => { if (i !== st.costume) { click(); tryOn(); } });
      swatch(it, c);
      const txt = el('div', 'b-item-text', it);
      el('div', 'b-item-name', txt, c.name);
      let state;
      if (owned) state = el('div', 'b-item-state ok', txt, 'Possédée');
      else if (c.unlock === 'shop') {
        state = el('div', 'b-item-state price', txt);
        el('span', 'coin', state);
        el('span', null, state, String(c.price));
      } else state = el('div', 'b-item-state lock', txt, 'Remporte le tournoi');
      if (!owned && c.unlock === 'shop') {
        const missing = c.price - Profile.coins;
        const b = btn(it, 'b-buy', missing > 0 ? `Encore ${missing}` : 'Acheter', () => {
          if (Profile.buy(item, c.price) === 'ok') { st.costume = i; rebuild(`${c.name} achetée !`); }
        });
        if (missing > 0) b.disabled = true;
        // le bouton ne déclenche pas l'essayage en plus de l'achat
        b.addEventListener('click', (e) => e.stopPropagation());
      }
      if (i === st.costume) it.setAttribute('aria-current', 'true');
    });
    // la tenue choisie reste visible dans la liste (défilement direct, sans scrollIntoView
    // qui ferait aussi défiler le calque mis à l'échelle)
    const cur = list.children[st.costume];
    if (cur) {
      if (layer.portrait) list.scrollLeft = Math.max(0, cur.offsetLeft - 24);
      else if (cur.offsetTop + cur.offsetHeight > list.clientHeight) list.scrollTop = cur.offsetTop - list.clientHeight / 2 + cur.offsetHeight / 2;
    }
    const sel = d.costumes[st.costume];
    const info = el('div', 'b-info', host);
    el('div', 'b-info-name', info, `${d.displayName} — ${sel.name}`);
    el('div', 'b-info-hint', info, Game.costumeAvailable(d, st.costume)
      ? 'Disponible à l\'écran de sélection'
      : 'Aperçu : touche une tenue pour l\'essayer');
    if (ctx.toast) el('div', 'b-toast', host, ctx.toast);
    let i = 0;
    for (const e of host.querySelectorAll('.h-top, .b-tabs, .b-item')) e.style.setProperty('--i', String(i++));
  });
}
