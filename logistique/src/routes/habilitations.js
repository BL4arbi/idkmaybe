// Habilitations de la personne connectée (justificatifs déposés dans QHSE) : consultation seule, ses propres documents seulement.
import { Router } from 'express';
import { requireLogin } from '../auth.js';
import { wrap } from '../utils.js';
import { mesHabilitations, monDocument } from '../services/habilitations.js';

const router = Router();
router.use(requireLogin());

router.get('/mes', wrap(async (req, res) => res.json(await mesHabilitations(req.user.nom))));

router.get('/doc/:id', wrap(async (req, res) => {
  const d = await monDocument(req.user.nom, req.params.id);
  const nom = encodeURIComponent(d.nom_fichier);
  res.setHeader('Content-Type', d.type_mime);
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${nom}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(Buffer.from(d.contenu));
}));

export default router;
