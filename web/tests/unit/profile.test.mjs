// Tests du profil local (pseudo, pièces, achats) et des tenues de boutique.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ProfileStore, sanitizeName, isValidName, REWARDS } from '../../src/app/profile.js';
import { Game } from '../../src/app/game.js';
import { Roster } from '../../src/data/roster.js';
import { Profile } from '../../src/app/profile.js';

test('pseudo : nettoyé, borné à 16 caractères, au moins 2', () => {
  assert.equal(sanitizeName('  Papa   Wemba  '), 'Papa Wemba');
  assert.equal(sanitizeName('<b>x</b>'), 'bx/b');
  assert.equal(sanitizeName('a'.repeat(30)).length, 16);
  assert.equal(isValidName(' a '), false);
  assert.equal(isValidName('Ko'), true);
});

test('création du profil : cadeau de bienvenue donné une seule fois', () => {
  const p = new ProfileStore();
  p.reset();
  assert.equal(p.chosen, false);
  assert.equal(p.create('x'), false);
  assert.equal(p.create('Mobutu', 2), true);
  assert.equal(p.coins, REWARDS.firstProfile);
  assert.equal(p.chosen, true);
  p.create('Mobutu II', 3);           // renommer ne redonne pas le cadeau
  assert.equal(p.coins, REWARDS.firstProfile);
  assert.equal(p.displayName, 'Mobutu II');
});

test('achat : pièces suffisantes, pas de double achat', () => {
  const p = new ProfileStore();
  p.reset();
  p.addCoins(350);
  assert.equal(p.buy('a', 500), 'coins');
  assert.equal(p.buy('a', 300), 'ok');
  assert.equal(p.coins, 50);
  assert.equal(p.buy('a', 300), 'owned');
  assert.equal(p.coins, 50);
});

test('récompenses : victoire, sans-faute, défaite, entraînement', () => {
  assert.equal(ProfileStore.rewardFor({ p1Won: true, wins: [2, 0] }).total, REWARDS.win + REWARDS.perfect);
  assert.equal(ProfileStore.rewardFor({ p1Won: true, wins: [2, 1] }).total, REWARDS.win);
  assert.equal(ProfileStore.rewardFor({ p1Won: false, wins: [1, 2] }).total, REWARDS.loss);
  assert.equal(ProfileStore.rewardFor({ p1Won: true, wins: [2, 0] }, { training: true }).total, 0);
});

test('tenues de boutique : disponibles seulement une fois achetées', () => {
  const mk = Roster.byId('mokonzi');
  Profile.reset();
  const before = Game.availableCostumes(mk);
  assert.ok(!before.includes(3));
  Profile.addCoins(1000);
  assert.equal(Profile.buy(`costume:mokonzi:3`, mk.costumes[3].price), 'ok');
  assert.ok(Game.availableCostumes(mk).includes(3));
  assert.ok(!Game.availableCostumes(Roster.byId('nkosi')).includes(3), 'achat propre à chaque combattant');
  Profile.reset();
});
