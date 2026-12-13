---
trigger: always_on
description: Toujours mettre à jour le changelog officiel de @solocial lors des nouvelles fonctionnalités, corrections ou montées de version.
---

# Changelog du compte officiel `@solocial`

À chaque nouvelle fonctionnalité, correction visible par l'utilisateur ou montée de version (`package.json`) :

1. Ajoute ou mets à jour l'entrée correspondante dans `CHANGELOG` dans `src/catalog/official.js` avec un numéro de version unique (ex. `0.4.6`) et un court texte en français.
   - Reste vague : dis sur quel aspect on a travaillé, jamais ce qui a été corrigé précisément.
   - Écris un post qu'on a envie de lire : chaleureux, imagé, sans jargon, sans nom de fichier, de modèle ou de mécanisme.
2. Si une nouvelle fonctionnalité gagnant à être découverte est ajoutée, envisage d'ajouter aussi une astuce « Saviez-vous que… » dans `TIPS` (`src/catalog/official.js`) avec une clé `tip:...` unique.
3. Ne modifie jamais la clé `version` d'une entrée `CHANGELOG` déjà publiée, sinon elle serait republiée en double.
