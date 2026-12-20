---
trigger: always_on
description: Toujours exposer les nouveaux paramètres et feature flags pertinents dans le panneau de configuration d'administration.
---

# Panneau de configuration d'administration (`#/admin`)

À chaque nouvelle fonctionnalité, module, limite, délai, réglage visuel ou comportemental qui pourrait être paramétré sans redéploiement :

1. Ajoute le paramètre correspondant dans `CONFIG_SCHEMA` (`src/services/appConfig.js`), dans la section adaptée (`appearance`, `content`, `features`, `behavior`, `integrations` ou `performance`), avec :
   - un `type` explicite (`boolean`, `number`, `string`, `textarea`, `url`, `color`, `select`, `list` ou `secret`) et des bornes cohérentes (`min`, `max`, `step`, `maxLength`, `maxItems`) ;
   - un `label` clair en français, une courte aide `help`, et une valeur `default` servant de fallback si la base est absente ou corrompue ;
   - `public: true` uniquement pour les réglages non sensibles nécessaires au client (jamais de secret ni de détail interne) ;
   - `secret: true` pour toute clé API, mot de passe ou jeton (stocké chiffré et automatiquement masqué dans les réponses et exports JSON).
2. Lis la valeur via `getRuntimeConfig(key, fallback)` côté serveur (ou `state.me.config` / `applyPublicConfig` dans `public/js/app.js` côté client) afin que la modification s'applique à chaud, sans recompilation ni redéploiement.
3. Si une fonctionnalité est activable/désactivable, prévois un *feature flag* dans la section `features` (ex. `features.<nom>`).
4. Ajoute ou mets à jour les tests correspondants (`test/admin_config.test.js`) pour vérifier la validation et la valeur par défaut.
