import app from './app.js';

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set — refusing to start (see .env.example).');
  process.exit(1);
}

// Secret des jetons : faible ou d'exemple = n'importe qui peut fabriquer un jeton. Avertissement fort (le démarrage n'est pas bloqué
// pour ne pas couper une installation existante : passer à un refus une fois le secret du serveur vérifié).
if (process.env.JWT_SECRET.length < 32 || process.env.JWT_SECRET === 'change-me') {
  console.error('ATTENTION : JWT_SECRET est trop court (moins de 32 caractères) ou vaut « change-me ». Générez-en un :');
  console.error("  node -e \"console.log(require('crypto').randomBytes(48).toString('hex'))\"");
  if (process.env.REQUIRE_STRONG_JWT_SECRET === '1') process.exit(1);
}

// Une erreur oubliée dans un traitement asynchrone est journalisée au lieu d'arrêter tout le serveur.
process.on('unhandledRejection', (err) => console.error('unhandledRejection:', err));

const port = process.env.PORT || 4100;
app.listen(port, () => console.log(`Tacquet Hub API listening on http://localhost:${port}`));
