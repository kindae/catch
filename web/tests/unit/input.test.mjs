// Tests de l'entrée joueur (sans DOM : cible d'événements simulée).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlayerInput } from '../../src/ui/input.js';

/** Simule un événement clavier (code physique) sur l'entrée. */
function key(inp, type, code) {
  const e = { code, repeat: false, target: null, preventDefault() {} };
  if (type === 'keydown') inp._keyDown(e); else inp._keyUp(e);
}

test("passer l'intro : seul POING compte au clavier, et les appuis sont oubliés", () => {
  const t = new EventTarget();
  const inp = new PlayerInput({ target: t });
  key(inp, 'keydown', 'KeyK');                 // pied
  assert.equal(inp.consumeSkip(), false);
  key(inp, 'keyup', 'KeyK');
  assert.equal(inp.next().pressed.size, 0, "l'appui « pied » de l'intro ne ressort pas au combat");
  key(inp, 'keydown', 'KeyJ');                 // poing
  assert.equal(inp.consumeSkip(), true);
  assert.equal(inp.next().pressed.size, 0);
  inp.dispose();
});

test("passer l'intro : n'importe quel bouton tactile", () => {
  const t = new EventTarget();
  const presses = ['jump'];
  const touch = { visible: true, joyVector: { x: 0, y: 0 }, isHeld: () => false,
    consumePresses: () => { const out = presses.splice(0); return out; } };
  const inp = new PlayerInput({ target: t, touch });
  assert.equal(inp.consumeSkip(), true);
  assert.equal(inp.consumeSkip(), false);
  inp.dispose();
});
