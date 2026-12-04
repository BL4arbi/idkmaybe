// Lot 1 : limite de connexion, jetons versionnés. Sans base de données.
import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'secret-de-test-assez-long-0123456789abcdef';
const { attente, echec, succes, _reset } = await import('../src/middleware/loginLimit.js');
const { signSessionToken, verifyToken } = await import('../src/services/tokens.js');

test('connexion : 10 échecs bloquent ce couple IP + identifiant seulement, pendant 15 min ; un succès remet à zéro', () => {
  _reset();
  for (let i = 0; i < 9; i++) echec('10.0.0.1', 'a@b.fr');
  assert.equal(attente('10.0.0.1', 'a@b.fr'), 0);
  echec('10.0.0.1', 'a@b.fr');
  assert.ok(attente('10.0.0.1', 'a@b.fr') >= 14);
  assert.equal(attente('10.0.0.1', 'autre@b.fr'), 0);            // un autre identifiant n'est pas bloqué
  assert.equal(attente('10.0.0.2', 'a@b.fr'), 0);                // une autre adresse non plus
  assert.equal(attente('10.0.0.1', 'a@b.fr', Date.now() + 16 * 60000), 0);   // la fenêtre expire
  succes('10.0.0.1', 'a@b.fr');
  assert.equal(attente('10.0.0.1', 'a@b.fr'), 0);
  _reset();
});

test('jeton : porte la version ; un jeton sans version vaut 0 ; HS256 seulement', () => {
  const t = signSessionToken({ id: 7, username: 'x', is_admin: false, token_version: 3 });
  assert.equal(verifyToken(t).ver, 3);
  const ancien = jwt.sign({ sub: 7 }, process.env.JWT_SECRET, { algorithm: 'HS256' });
  assert.equal(verifyToken(ancien).ver ?? 0, 0);
  const autre = jwt.sign({ sub: 7 }, process.env.JWT_SECRET, { algorithm: 'HS512' });
  assert.throws(() => verifyToken(autre));
  assert.throws(() => verifyToken(jwt.sign({ sub: 7 }, 'autre-secret-different-de-celui-attendu-xx')));
});
