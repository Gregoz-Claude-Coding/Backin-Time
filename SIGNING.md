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

## Brancher un certificat .pfx (OV/EV)

1. Encodez le fichier : `base64 -w0 certificat.pfx` (ou `certutil -encode` sous Windows).
2. Dans GitHub → *Settings → Secrets and variables → Actions*, créez :
   - `WIN_CSC_LINK` : le contenu base64 du .pfx ;
   - `WIN_CSC_KEY_PASSWORD` : son mot de passe.
3. Relancez le workflow : electron-builder signe automatiquement l'installateur et l'application.
   Sans ces secrets, le build reste non signé (comportement actuel).

Pour Artifact Signing ou SignPath, il faut ajouter l'étape correspondante au workflow
(`azure/trusted-signing-action` ou `signpath/github-action-submit-signing-request`) : à faire une
fois le compte validé.

## En attendant

- Téléchargez l'installateur depuis une **Release** plutôt que depuis le zip d'artefact.
- Si Windows indique « fichier bloqué » : clic droit sur le fichier → *Propriétés* → cocher
  **Débloquer** → *OK*. Sinon, « Informations complémentaires » → « Exécuter quand même ».
