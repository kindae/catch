// Arènes (liste ARENAS de scripts/autoload/game.gd) : une seule disponible pour l'instant.
export const ARENAS = Object.freeze([
  { id: 'kinshasa_ring', name: 'Ring populaire de Kinshasa', available: true },
  { id: 'quartier', name: 'Terrain de quartier', available: false },
  { id: 'marche', name: 'Marché congolais', available: false },
  { id: 'fleuve', name: 'Arène du fleuve Congo', available: false },
  { id: 'village', name: 'Village traditionnel', available: false },
  { id: 'stade_nuit', name: 'Stade de nuit', available: false },
  { id: 'foret', name: 'Arène mystique de la forêt', available: false },
  { id: 'urbain', name: 'Terrain urbain abandonné', available: false },
]);

/** Arène par identifiant (la première si inconnue). */
export function arenaById(id) {
  return ARENAS.find((a) => a.id === id) ?? ARENAS[0];
}
