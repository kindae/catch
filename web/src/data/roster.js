// Registre des combattants (port de scripts/fighters/roster.gd).
// Pour ajouter un combattant : écrire sa fonction create…() dans fighters.js
// et l'ajouter à CREATORS.
import { createMokonzi, createNkosi, createUpcoming } from './fighters.js';

const CREATORS = [createMokonzi, createNkosi, createUpcoming];

/** @type {import('./fighters.js').FighterData[]} */
let cache = [];

export const Roster = {
  /** Tous les combattants (jouables puis à venir), construits une seule fois. */
  all() {
    if (cache.length === 0) {
      for (const create of CREATORS) {
        const r = create();
        if (Array.isArray(r)) cache.push(...r);
        else cache.push(r);
      }
    }
    return cache;
  },

  /** Combattants jouables uniquement. */
  playable() {
    return this.all().filter((f) => f.playable);
  },

  /** Combattant par identifiant ; le premier du registre si l'identifiant est inconnu. */
  byId(id) {
    const all = this.all();
    for (const f of all) if (f.id === id) return f;
    return all[0];
  },
};
