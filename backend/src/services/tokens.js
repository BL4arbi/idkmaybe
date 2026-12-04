import jwt from 'jsonwebtoken';

const SECRET = process.env.JWT_SECRET;

// `ver` = users.token_version : changer ou réinitialiser le mot de passe, ou désactiver le compte, l'incrémente et
// invalide tous les jetons déjà émis. Les anciens jetons (sans `ver`) valent version 0.
export function signSessionToken(user) {
  return jwt.sign(
    { sub: user.id, username: user.username, admin: user.is_admin, ver: user.token_version ?? 0 },
    SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '30d', algorithm: 'HS256' }
  );
}

export function verifyToken(token) {
  return jwt.verify(token, SECRET, { algorithms: ['HS256'] });
}
