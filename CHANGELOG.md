# Journal des versions

## 0.4.0 — HTML5, fluidité mesurée, nouveaux menus (décembre 2026)

Le jeu passe de Godot à **HTML5 (Three.js 0.187 + Vite)**, dans `web/`. L'APK Android est
produit avec **Capacitor 6** : [`apk/catch243-v0.4.0-html5.apk`](apk/catch243-v0.4.0-html5.apk?raw=1)
(6,9 Mo, contre 26 Mo pour la v0.2.0 Godot). La même version web pourra être hébergée telle
quelle (`web/dist`) le jour où un hébergement sera disponible.

### Méthode

Chaque correction a été mesurée, pas jugée « au feeling ».
- **Banc d'essai** Playwright (`web/bench`) : le jeu joue seul pendant 60 s, avec un pilote
  qui se déplace, frappe, saute et se transforme vraiment.
- **Mesures relevées** : durée d'image (médiane, p95, p99, pire), à-coups, temps par
  sous-système, calcul du jeu séparé du rendu, shaders compilés pendant le combat,
  allocations JS (échantillonnage V8).
- **Référence** : la version de départ est gardée dans un worktree (étiquette locale
  `html5-baseline`). Chaque correction a été comparée à elle, une à la fois.
- **Limite du banc** : le conteneur n'a pas de GPU. Chromium y dessine avec SwiftShader
  (logiciel, environ 0,28 s par mégapixel). Les durées d'image mesurent donc surtout le coût
  en pixels, comme un indicateur de charge GPU, et pas les i/s d'un vrai téléphone.
  - Les mesures de **cadence** utilisent une fenêtre minuscule (320 x 180), pour que le
    rendu suive.
  - Les écrans 75, 120 et 144 Hz sont simulés.
  - Le bruit de la machine virtuelle est fort (même build : 59,9 puis 48,3 i/s à quelques
    minutes d'écart). Les décisions sur la cadence reposent donc sur des **mesures
    alternées et répétées**, ancien contre nouveau.

### Performance — avant / après (banc, 60 s de combat)

| Configuration | Pixels calculés | Image médiane avant → après | Pire image |
|---|---|---|---|
| PC 1080p, écran x2 | 7,0 Mpx → 1,6 Mpx | **1 567 → 367 ms (−77 %)** | 1 700 → 417 ms |
| Téléphone 390 x 844, dpr 3 | 2,5 Mpx → 1,6 Mpx | **567 → 350 ms (−38 %)** | 650 → 433 ms |
| PC 720p, dpr 1 | 0,78 → 0,92 Mpx | 217 → 233 ms (+8 %) | 267 → 300 ms |

En 720p, le rendu se fait désormais à la résolution native (1280 x 720 au lieu de 1177 x 662,
mise à l'échelle). L'image est plus nette pour +18 % de pixels et seulement +8 % de temps ;
c'est un choix volontaire.

| Mesure | Avant | Après |
|---|---|---|
| Shaders compilés **pendant** le combat | 3 (pire image 50 à 67 ms) | **0** (pire image 33 ms) |
| Créations en combat (pire image) | 3 à 5 | 2 à 4, presque toutes des sources sonores Web Audio : à usage unique par conception, non recyclables, très légères. Échantillonneurs d'animation, instants d'impact et géométries des corps sont préparés au chargement |
| Allocations JS | 2 662 Ko/s | **1 597 Ko/s (−40 %)** |
| Calcul du jeu par image (1080p x2) | 0,70 ms | 0,49 ms |
| Écran 144 Hz : cadence | 60 i/s hachés (écart-type 4,1 ms, 57 à-coups) | 48 i/s réguliers (écart-type 1,4 ms), voir ci-dessous |
| Écran 75 Hz : cadence | mélange 13,3 / 26,7 ms (écart-type 5,9 ms, 919 à-coups) | 37,5 i/s réguliers (écart-type 1,9 ms, 2 à-coups) ; variable selon la charge de la machine de mesure |

### Ce qui a changé

- **Cadence calée sur l'écran** (`app/pacer.js`). Il n'y a plus de limite fixe à 60.
  - Le rendu suit le rafraîchissement réel : 60, 75, 90, 120 ou 144 Hz sur ordinateur, 60 au
    plus sur téléphone (batterie et chaleur).
  - Si l'appareil ne suit pas, la cadence baisse sur un **diviseur entier** de l'écran
    (72 i/s réguliers à 144 Hz plutôt que 60 hachés).
  - Elle remonte toute seule, avec des essais de plus en plus espacés en cas d'échec.
  - Les hoquets brefs du navigateur (moins de 0,4 s) ne la font plus chuter.
  - Les ratés fréquents mais diffus la font descendre à une cadence régulière. Mesure
    alternée en période chargée : 33 i/s réguliers (2 à-coups) au lieu de 48 i/s hachés
    (730 à-coups).
  - Le calcul du jeu reste à pas fixe de 60 Hz, et l'affichage est interpolé.
- **Budget de pixels par niveau de qualité** : 0,55 / 0,95 / 1,6 / 2,2 Mpx. L'image reste nette
  sans calculer 7 Mpx sur un écran 4K ou Retina.
- **Qualité automatique** : elle baisse d'abord la résolution (jusqu'à x0,6), et seulement
  ensuite la cadence. Elle n'agit que quand le rendu est réellement le goulot.
- **Préparation au chargement** : tous les shaders sont compilés, effets allumés et éteints,
  et les corps et animations sont préparés avant le combat.
  - Les objets d'effets sont recyclés (réserves créées au chargement).
  - La lumière d'impact est éteinte (`visible = false`) quand elle ne sert pas.
- **Rien n'est redessiné derrière un écran opaque** : en pause, une seule image est dessinée.
- **Moins d'allocations** :
  - le nez avait un matériau partagé entre maillage animé et maillage fixe, ce qui forçait
    Three.js à recalculer le programme à chaque image : il a maintenant son propre matériau ;
  - couleurs et noms du HUD sont mis en cache.

### Menus

- **Chargement** : barre de progression réelle, étapes et astuces.
- **Connexion** : profil local avec pseudo et couleur d'avatar, cadeau de bienvenue de
  250 pièces, ou « Jouer en invité ».
- **Accueil** : refait sur l'arène vivante, avec des dégradés sombres.
- **Boutique** : 3 nouvelles tenues payables en pièces (Zaïre 74, Sapeur, Nuit de Kin), avec
  essai en direct sur le combattant.
- **Pièces** : gagnées en combat (victoire 100, défaite 30, sans perdre de manche +50, tournoi
  +400, survie +20 par adversaire). Aucun achat réel.
- **Formats** : paysage et portrait.
- **Fluidité sur téléphone** :
  - pas de flou d'arrière-plan (`backdrop-filter`) sur téléphone ;
  - les animations ne touchent que `transform` et `opacity` ;
  - `prefers-reduced-motion` est respecté.
- **Captures avant / après** : [`docs/captures/html5/`](docs/captures/html5/).

### APK Android (Capacitor)

- Plein écran immersif, écran maintenu allumé pendant le jeu.
- Bouton Retour : pause en combat, accueil depuis les menus, fermeture depuis l'accueil.
- Icône et écran de démarrage du jeu.
- Même identifiant que la v0.2.0 (`com.catch243.game`) mais une autre clé de debug :
  **désinstaller la v0.2.0 avant d'installer la v0.4.0**.

### Tests

- 91 tests unitaires : logique, IA, cadence d'images avec écran simulé (60, 75, 120 et 144 Hz,
  surcharge, hoquets, ratés diffus), boucle, profil et pièces.
- Parcours complet dans Chromium (`npm run test:e2e`) : connexion, boutique, achat, combat,
  pause, transformation, K.O., résultats, commandes tactiles. 0 erreur console.

### Limites connues et à vérifier sur un vrai appareil

- Les chiffres ci-dessus viennent d'un rendu logiciel. Sur un vrai GPU, le coût par pixel est
  bien plus faible.
- Une partie des allocations restantes vient des appels WebGL de Three.js (envoi des
  uniformes), pas du code du jeu.
- L'effet de la lumière d'impact éteinte n'est pas mesurable sur le banc.
- L'APK n'a pas pu être lancé ici (pas d'émulateur). À tester sur téléphone : voir la section
  « À tester » du bilan.

## 0.2.0 — corps CC0 et animations réelles

Prototype Godot 4.4 : mannequin Universal Animation Library de Quaternius (CC0), animations
retransférées, APK arm64 de 26 Mo.

## 0.1.0 — premier prototype jouable (Godot 4.4)
