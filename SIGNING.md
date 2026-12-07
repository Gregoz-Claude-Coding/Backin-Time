# Signature de l'installateur (SmartScreen)

Windows affiche « fichier bloqué » / « Windows a protégé votre ordinateur » pour tout exécutable
**non signé**. Seul un certificat de signature de code délivré par une autorité reconnue le supprime ;
un certificat auto-signé ne change rien. Aucun certificat ne peut être créé depuis ce dépôt : il doit
être acheté ou obtenu auprès d'un fournisseur (il identifie une personne ou une société).

## Options

| Option | Coût | Effet SmartScreen |
|---|---|---|
| **Microsoft Artifact Signing** (ex. Trusted Signing, Azure) | ~10 $/mois | réputation immédiate pour l'éditeur vérifié |
| **SignPath Foundation** | gratuit, projets open source publics | signature reconnue, dépôt public requis |
| Certificat OV (Sectigo, SSL.com…) | ~100–250 €/an | l'avertissement disparaît après avoir gagné de la réputation |
| Certificat EV | ~250–500 €/an | réputation immédiate |

## Attention : plus de fichier .pfx

Depuis 2023, les nouveaux certificats de signature de code (OV comme EV) sont fournis avec la clé
privée **sur un jeton USB ou dans un service cloud** : on ne peut plus les exporter en `.pfx`. Une
signature depuis GitHub Actions passe donc par un service de signature cloud (Artifact Signing,
SignPath, SSL.com eSigner, DigiCert KeyLocker…) et non par de simples secrets `CSC_LINK`. Les secrets
`WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` du workflow ne servent que si vous disposez d'un ancien
certificat `.pfx` exportable.

## Étapes générales

1. Choisir le fournisseur (tableau ci-dessus) et faire valider votre identité (pièce d'identité pour
   une personne ; documents d'entreprise pour une société). Comptez de quelques heures à quelques jours.
2. Me communiquer le fournisseur choisi (jamais les clés ni mots de passe dans une conversation) :
   j'ajoute l'étape de signature au workflow et vous créez les secrets correspondants dans GitHub →
   *Settings → Secrets and variables → Actions*.
3. Relancer le build : l'installateur sort signé.

## Voie retenue : SignPath Foundation (dépôt public, particulier)

1. Rendez le dépôt public : GitHub → *Settings → General → Danger Zone → Change visibility →
   Make public*. Le dépôt contient une licence MIT et aucune donnée personnelle.
2. Déposez la demande sur <https://signpath.org/apply> (formulaire « SignPath Foundation ») : nom du
   projet, URL du dépôt, licence MIT, description. Ils examinent le projet ; un projet très récent
   peut être refusé ou demander un délai : si c'est le cas, passez à Artifact Signing.
3. Une fois accepté, vous créez un compte SignPath, vous me donnez le nom de l'organisation et du
   projet (identifiants non secrets), et vous ajoutez un jeton d'API comme secret GitHub
   `SIGNPATH_API_TOKEN`. J'ajoute alors l'étape `signpath/github-action-submit-signing-request` au workflow.
4. Le certificat sera au nom de « SignPath Foundation » (et non le vôtre), ce qui est normal.

## En attendant

- Téléchargez l'installateur depuis une **Release** plutôt que depuis le zip d'artefact.
- Si Windows indique « fichier bloqué » : clic droit sur le fichier → *Propriétés* → cocher
  **Débloquer** → *OK*. Sinon, « Informations complémentaires » → « Exécuter quand même ».
