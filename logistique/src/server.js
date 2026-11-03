import app from './app.js';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set (see .env.example).');
  process.exit(1);
}

const port = process.env.PORT || 4200;
app.listen(port, () => console.log(`Tacquet Logistique listening on http://localhost:${port}`));
