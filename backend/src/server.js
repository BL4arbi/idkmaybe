import app from './app.js';

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set — refusing to start (see .env.example).');
  process.exit(1);
}

// Une erreur oubliée dans un traitement asynchrone est journalisée au lieu d'arrêter tout le serveur.
process.on('unhandledRejection', (err) => console.error('unhandledRejection:', err));

const port = process.env.PORT || 4100;
app.listen(port, () => console.log(`Tacquet Hub API listening on http://localhost:${port}`));
