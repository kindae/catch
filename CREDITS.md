# Crédits et licences des ressources

Tout le code, les shaders, les animations procédurales, les sons et la musique de Catch 243
sont originaux et générés par le projet.

## Ressources tierces

| Ressource | Auteur | Licence | Source | Utilisation |
|---|---|---|---|---|
| Universal Animation Library (Standard) : mannequin humanoïde riggé + 45 animations | Quaternius | **CC0 1.0** (domaine public, usage commercial autorisé, sans attribution obligatoire) | [quaternius.com](https://quaternius.com/packs/universalanimationlibrary.html) · [OpenGameArt](https://opengameart.org/content/universal-animation-library) | Corps des combattants (`assets/characters/ual/`), clips : garde, marche, direct, crochet, réactions aux coups, chute K.O., saut, sort, danse |

Le texte de licence d'origine est conservé dans `assets/characters/ual/LICENSE_CC0.txt`.
Même si le CC0 ne l'exige pas, nous remercions Quaternius pour ce travail.

### Ressources évaluées mais non intégrées

- **Universal Animation Library 2** (Quaternius, CC0) : squelette différent (nommage Unreal),
  aucun coup de pied. À intégrer plus tard par retargeting (animation de relevé `LayToIdle`,
  `Hit_Knockback`, `Melee_Hook`, `Idle_FoldArms`).
- Les modèles et animations Mixamo ne sont **pas** utilisés : leur licence interdit de
  redistribuer les fichiers bruts dans un dépôt public.
