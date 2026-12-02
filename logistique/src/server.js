import app from './app.js';
import { seedVehicules } from './services/seed.js';
import { prechauffer } from './services/planning.js';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set (see .env.example).');
  process.exit(1);
}

// Une erreur oubliée dans un traitement asynchrone est journalisée au lieu d'arrêter tout le serveur.
process.on('unhandledRejection', (err) => console.error('unhandledRejection:', err));

const port = process.env.PORT || 4200;
// A failed initial load must never stop the server: it only logs.
await seedVehicules().catch((err) => console.error('Chargement initial des véhicules impossible :', err.message));
app.listen(port, () => console.log(`Tacquet Logistique listening on http://localhost:${port}`));
prechauffer();
