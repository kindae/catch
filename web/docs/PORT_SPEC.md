# Spécification du portage HTML5 (Three.js) — contrat entre modules

Source de vérité du comportement : le projet Godot à la racine du dépôt (`scripts/`, `shaders/`).
Le portage est **fidèle** : mêmes règles, mêmes valeurs, même frame data, même IA, mêmes écrans.
On ne fait PAS d'optimisation spéculative à ce stade (elles viendront après mesure), mais on
n'ajoute pas non plus d'inefficacité gratuite. Code en JavaScript moderne (modules ES), JSDoc
léger, **commentaires en français**. Pas de TypeScript. Dépendance unique : `three@0.187.0`
(+ `three/examples/jsm/...` : GLTFLoader, EffectComposer, UnrealBloomPass, SkeletonUtils si besoin).

## Arborescence (`web/src/`)

```
core/      vec3.js (Vec3, clamp, lerp, moveToward, angleDifference, DEG)  [écrit]
           events.js (Emitter: on/off/emit)                                [écrit]
           rng.js (Rng déterministe: next, range, int)                     [écrit]
data/      moves.js      MoveData, PowerData, baseMoves(), defaultCostumes()
           fighters.js   createMokonzi(), createNkosi(), createUpcoming()
           roster.js     Roster.all(), Roster.playable(), Roster.byId(id)
           grabs.js      GRAB_SEQS, grabOffsetAt(seq, f)
           arenas.js     ARENAS (liste, une seule disponible)
logic/     fighter.js    class Fighter (machine à états 60 Hz) + S (états) + FighterCmd
           match.js      class Match (arbitre, manches, projectiles, événements)
           projectile.js class Projectile
           ai.js         class FighterAI (4 niveaux)
render/    anim-lib.js   AnimLib : poses clés, sample(id, frame) (spline cardinale), hasAnim
           fighter-view.js  class FighterView (corps skinné GLB + clips + retargeting + costume)
           arena-kinshasa.js class KinshasaArena (géométrie, lumières, foule instanciée)
           vfx.js        class Vfx (étincelles, poussière, anneaux, sphères, lumière d'impact)
           camera.js     class FightCamera
           projectile-view.js  visuels des projectiles (orbe, onde de choc)
           quality.js    PROFILES (faible/moyen/élevé/ultra)
           renderer.js   création WebGLRenderer, environnement, post-traitement (bloom)
audio/     sfx.js        class Sfx (WebAudio, sons synthétisés + musique + foule)
ui/        input.js      PlayerInput (clavier, manette, tactile -> FighterCmd)
           touch.js      TouchControls (joystick + 8 boutons, DOM/Canvas)
           hud.js        Hud (barres, chrono, annonces, combos)
           menus.js      écrans : accueil, sélection, options, pause, résultats
           styles.css    styles de l'interface
app/       settings.js   Settings (profil, FPS, volumes, contrôles) — localStorage
           game.js       Game (mode, sélection, progression, déblocages) — localStorage
           presenter.js  relie les événements de Match aux vues (vfx, caméra, hud, sons)
           loop.js       boucle principale (pas fixe 60 Hz logique + rendu)
           main.js       démarrage, chargement, navigation entre écrans
perf/      profiler.js   chronométrage par sous-système (voir « Mesure »)
```

## Conventions de coordonnées

- Y vers le haut, unités en mètres. Un combattant **regarde -Z** dans son repère local.
- Orientation = un seul angle `rotY` (radians). Regarder une direction `d` : `rotY = atan2(-d.x, -d.z)`.
- `fwd(rotY) = (-sin rotY, 0, -cos rotY)`, `right(rotY) = (cos rotY, 0, -sin rotY)`.
- Point local -> monde : `x' = x cos + z sin ; z' = -x sin + z cos` puis + position.
- Poses d'AnimLib : angles en degrés, **ordre d'Euler 'YXZ'** (comme Godot), clé spéciale `pos`
  (décalage du bassin). Mêmes conventions de signes que `scripts/visual/anim_lib.gd`.
- Ring : zone de combat ±3,45 m (`ArenaBase.half_extent`), cordes à 3,8 m.

## Logique (doit tourner dans Node, sans Three.js ni DOM)

### `logic/fighter.js`
```js
export const S = { INTRO, IDLE, WALK, JUMP, ATTACK, BLOCK, BLOCKSTUN, HITSTUN, STAGGER, RECOVER,
  KNOCKDOWN, GETUP, DODGE, GRAB_TRY, GRAB_ATK, GRABBED, CAST, TRANSFORM, PIN_ATK, PINNED, KO,
  VICTORY, DEFEAT }   // entiers 0..22, même ordre que Godot
export class FighterCmd { dir: Vec3; block: bool; pressed: Set<string>; press(a); clear() }
export class Fighter {
  constructor(data, index)
  // état lu par le rendu
  data; index; position: Vec3; rotY; state; sframe; hp; stamina; energy; transformed;
  anim: string; animFrame: number; animMarks: [s, a, t] | null; animFrozen: bool;
  move: MoveData|null; opponent: Fighter; arbiter: Match;
  events: Emitter   // 'whoosh','land'{soft},'dodge','denied'{what},'guard_break',
                    // 'transform_start','transform_burst','transform_end','cast_start','ult_rush'
  tick(cmd)
  fwd(out?), right(out?), hurtboxes(), hitboxWorld(out?), isHitActive(), canBeStruck(), …
  // + toutes les méthodes de fighter.gd (receiveHit, receiveBlock, beginGrabSequence…)
}
```
Ports 1:1 des méthodes de `scripts/combat/fighter.gd` en camelCase.

### `logic/match.js`
```js
export const Phase = { INTRO, ROUND_START, FIGHT, ROUND_END, MATCH_END }
export class Match {
  constructor({ p1, p2, ai1Level|null, ai2Level|null, training=false, roundsToWin=2,
                headless=false, carryHpRatio=1, survival=false, inputProvider, skipProvider })
  fighters: [Fighter, Fighter]; phase; phaseT; roundNum; wins; timerFrames; hitstop;
  timeScale   // 1 normalement, <1 pendant les ralentis : la boucle l'applique
  events: Emitter
  stats: { hits, damage, maxCombo, parries, grabs, powers, transforms, ults, ticks }
  projectiles: Projectile[]
  step()          // UN tick logique (1/60 s)
  timerText()
}
```
`inputProvider(index) -> FighterCmd|null` fournit la commande du joueur humain (null = IA).
`skipProvider() -> bool` : « passer la présentation » pendant INTRO (POING au clavier/manette ou
n'importe quel bouton tactile : `PlayerInput.consumeSkip()`). `inputProvider` n'est jamais appelé
pendant INTRO (comme `next_cmd()` dans match.gd).
**Match n'appelle jamais le rendu, le son ou l'interface** : il émet des événements.
Événements de `match.events` (arguments entre accolades = un objet) :

| nom | données | consommateur |
|---|---|---|
| `spark` | {x,y,z,color:[r,g,b],big} | Vfx |
| `dust` | {x,z,big} | Vfx |
| `ring` | {x,z,color,radius,duration} | Vfx |
| `burst` | {x,y,z,color,radius,duration} | Vfx |
| `shake` | amount | Caméra |
| `camera` | {mode:'grab'|'release'|'focus', target:index, duration, dist, height, orbit} | Caméra |
| `announce` | {text,duration,color} | HUD |
| `subtitle` | {text,duration} | HUD |
| `side_msg` | {index,text} | HUD |
| `combo` | {index,hits} | HUD |
| `sfx` | {name, pitchVar, volDb} | Sfx |
| `excitement` | value 0..1 | Arène (foule) + Sfx |
| `projectile_spawn` | projectile | ProjectileView |
| `projectile_end` | projectile | ProjectileView |
| `phase` | phase | App |
| `finished` | result | App |
| `fighter_event` | {index, kind, info} | Presenter (relais des événements Fighter) |

Les couleurs sont des tableaux `[r,g,b]` dans 0..1 (pas d'objet Three dans la logique).
Le mode tête-à-tête « intro » (présentation) doit fonctionner en headless (sauté).

### `logic/ai.js`
`new FighterAI(fighter, level, rng)`, `nextCmd(projectiles) -> FighterCmd`, `dummyMode`.

## Rendu

### `render/fighter-view.js`
```js
export class FighterView {
  constructor(fighterOrActor, data, costumeIndex, assets, quality)
  // fighterOrActor expose : position{x,y,z}, rotY, anim, animFrame, animMarks, animFrozen, transformed
  object3d: THREE.Object3D            // à ajouter à la scène
  update(dt, alpha)                   // alpha = fraction d'interpolation entre deux ticks
  onTick()                            // appelé après chaque tick logique (mémorise les transformées)
  flash(amount)
  jointWorld(name, out)               // 'chest','hd_r','head','pelvis'
  dispose()
}
```
Port de `fighter_rig.gd` + `skinned_body.gd` : le corps est le mannequin CC0
`/assets/ual_mannequin.glb` (chargé une fois par `assets`, cloné avec `SkeletonUtils.clone`).
Clips réels via `THREE.AnimationMixer` (temps imposé par la logique, pas de lecture libre),
retargeting des poses procédurales, fondu par os, régions de costume calculées sur les poids des
os et peintes par shader (`onBeforeCompile` sur `MeshStandardMaterial` pour garder skinning et
éclairage), aura (2e matériau additif), yeux émissifs, accessoires attachés aux os, ombre de contact.
**Attention** : GLTFLoader « assainit » les noms de nœuds (`DEF-spine.001` -> `DEF-spine001`,
`DEF-upper_arm.L` -> `DEF-upper_armL`). Les clips gardent leur nom d'origine (`Idle_Loop`, `Walk_Loop`…).

### `render/arena-kinshasa.js`
`new KinshasaArena(quality)`, `.object3d`, `.halfExtent = 3.45`, `.setExcitement(v)`,
`.update(dt)`. Port de `kinshasa_ring.gd` + shaders (`ring_mat`, `cloth`, `crowd`, `fx_add`).

### `render/vfx.js`, `render/camera.js`, `render/projectile-view.js`
Ports de `vfx.gd`, `fight_camera.gd`, et de la partie visuelle des projectiles de `match.gd`.
`FightCamera` : `setup(a,b)`, `shake(x)`, `focus(target,…)`, `release()`, `mode`, `update(dt)`,
`screenRight(out)`, `screenForward(out)`. La caméra lit les positions **interpolées** des vues.

### `render/quality.js`
Profils identiques à `settings.gd` (scale, msaa, shadows, shadowSize, glow, crowd, particles,
fog, lights, auraShell). Résolution (v0.4.0) : **budget de pixels par niveau**
`PIXEL_BUDGET` = [0,55 ; 0,95 ; 1,6 ; 2,2] mégapixels, via `pixelRatioFor(w, h, dpr, niveau, échelle)` :
l'image reste nette (jamais en dessous de la taille CSS si le budget le permet) mais un écran
1080p x2 ou un téléphone dpr 3 ne calcule plus 7 Mpx / 2,5 Mpx. `?off=budget` rétablit
l'ancien calcul (`dpr x scale`) pour comparer. Qualité automatique (`app/auto-quality.js`) :
baisse l'échelle seulement quand le rendu est le goulot, avant que la cadence ne baisse.

## Interface
DOM + CSS au-dessus du canvas. HUD, commandes tactiles (joystick flottant + boutons POING, PIED,
PRISE, SAUT, GARDE, ESQUIVE, MYSTIQUE, TRANSFO/ULTIME), menus (chargement `#boot`, connexion,
accueil, boutique — `ui/home.js` —, sélection, options, pause + guide des commandes, résultats),
textes en français. Les menus s'affichent sur l'arène vivante (`app/menu-stage.js`, cadrage
`right` / `select`) avec des dégradés sombres ; pas de `backdrop-filter` sur téléphone ; les
animations CSS ne touchent que `transform` et `opacity`. Profil local (`app/profile.js` :
pseudo, avatar, pièces gagnées en combat, achats) dans `localStorage` (`catch243.profile`). Clavier : WASD/ZQSD/flèches, J K L, I/Maj,
U, Espace, O, P, Échap, F3. Manette via Gamepad API.

## Boucle (`app/loop.js` + `app/pacer.js`)
Logique à pas fixe 60 Hz (accumulateur, 4 pas au plus, `timeScale` appliqué), rendu interpolé.
Version de départ : limite fixe à 60 images/s (comme `Engine.max_fps = 60`).
Depuis v0.4.0, **régulateur de cadence** (`FramePacer`) : le rendu suit le rafraîchissement de
l'écran (60, 75, 90, 120, 144 Hz…) sur un diviseur entier de la synchro verticale, appris
uniquement sur les intervalles où le navigateur n'était pas occupé. Si l'appareil ne suit pas
(taux d'images manquées > 25 %), le diviseur augmente (cadence plus basse mais régulière) ; il
redescend quand le travail lissé repasse sous 60 % du budget, avec un délai qui double (2, 4,
8, 16, 30 s) si la remontée échoue. `holdLoadIncrease` laisse d'abord la qualité automatique
baisser la résolution. Mode éco : 30 images/s. Préparation au chargement : `prewarmKit` (corps,
animations) et compilation de tous les shaders (lumières allumées et éteintes) avant le combat.

## Mesure (`perf/profiler.js`)
```js
import { Profiler } from '../perf/profiler.js'   // [écrit]
const t0 = Profiler.t(); /* … */ Profiler.add('ai', t0);   // chronométrer un sous-système
Profiler.count('spawn')   // compter une création d'objet en cours de jeu
```
La boucle appelle `Profiler.frameStart(now)` / `Profiler.frameEnd(now)`.
Sous-systèmes nommés : `logic` (dont `ai`, `logic.fighters`, `logic.collide`, `logic.projectiles`),
`present` (événements -> vues), `views` (animation des personnages), `vfx`, `camera`, `ui`,
`render` (appel `renderer.render`/composer), `spawn` (toute création d'objet en cours de jeu).
`window.__catch243` expose : `profiler`, `match`, `game`, `settings`, `startBench(opts)`.

## Tests
- `npm test` : tests unitaires Node (`node --test tests/unit/`).
- `npm run selftest` : port de `--selftest` (combats IA contre IA headless, validation des données).

## Écarts volontaires avec Godot (documentés)
- **Pas de corps procédural de repli** (`use_skinned_models = false` / modèle absent dans
  `fighter_rig.gd`) : le mannequin GLB fait partie du build web ; s'il ne se charge pas, le jeu
  affiche une erreur de chargement. La clé `useSkinnedModels` reste sauvegardée (compatibilité),
  mais n'est lue par personne ; le réglage n'apparaît ni dans les Options Godot ni dans le web.
- **Portrait** (Godot est verrouillé en paysage) : caméra de combat à champ élargi (champ
  horizontal 16:9 visé, 70° vertical au plus) et recul x1,2 au plus ; scène de menu centrée
  sous les boutons (champ 60°) ; boutons du menu pleine largeur (84 px virtuels) ; textes de la
  fiche de sélection et libellés tactiles agrandis. Le paysage reste identique à Godot.
- **Options** : « Retour » hors de la zone qui défile (sinon hors écran en 1280 x 720), bas de
  la liste estompé tant qu'il reste des réglages cachés.
- **Pause** : contenu à y = 156 (au lieu de 50) pour ne pas recouvrir les jauges ni le chrono.
- **Coque d'aura et émission du corps** calculées en linéaire, comme le rendu Godot « Mobile »
  (Vulkan) du jeu : en sRGB (« Compatibility »), le combattant transformé saturait en orange.
- **Bouton Retour Android** : plugin Capacitor App (`backButton`, `exitApp()` sur l'accueil) quand
  `window.Capacitor` est présent, sinon événement `backbutton` / `popstate`.
- **Redimensionnement du rendu** différé au début de l'image suivante (`renderer.js`) : un
  `setSize` après le rendu vidait le canevas (image noire pendant la résolution adaptative).
