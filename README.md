# Backin-Time

Une « machine à remonter le temps » pour Windows, dans l'esprit de Time Machine :
Backin-Time sauvegarde vos dossiers personnels (Bureau, Documents, Téléchargements, Images…)
sur une clé USB, puis vous laisse **revenir dans le temps** pour retrouver un fichier supprimé,
déplacé ou modifié.

L'interface imite l'Explorateur Windows posé devant un décor (aurore boréale pour l'instant).
La molette fait défiler les sauvegardes : on la pousse vers l'avant pour remonter dans le temps,
vers l'arrière pour revenir au présent.

## Utilisation

1. Au premier lancement, choisissez la clé USB, les dossiers à sauvegarder et la fréquence.
   La première sauvegarde démarre aussitôt.
2. Ensuite Backin-Time sauvegarde en arrière-plan (icône dans la zone de notification) à intervalle
   régulier, et dès que la clé est rebranchée. Seuls les fichiers nouveaux ou modifiés sont copiés.
3. Pour récupérer quelque chose : ouvrez Backin-Time, remontez dans le temps (molette, flèches ou
   frise de droite), ouvrez le dossier voulu, sélectionnez les fichiers, puis **clic droit › Restaurer**
   ou bouton **Restaurer**. Ils reviennent à leur emplacement d'origine ; « Restaurer vers… » permet
   de les déposer ailleurs. Si un fichier du même nom existe déjà, vous choisissez : remplacer, garder
   les deux ou ignorer.

Raccourcis : `↑` / `↓` changent de date, `Ctrl+A` sélectionne tout, `Échap` désélectionne.

## Développement

```
npm test            # moteur, planificateur et service (Node pur)
npm run preview     # interface seule dans un navigateur, avec données fictives (http://localhost:5173/src/renderer/index.html)
npm run prepare:ui  # prépare l'interface (dist-ui) et le service (src-tauri/resources/app)
npm run build       # installateur Windows (Tauri + WebView2) ; nécessite Rust, la CLI Tauri et node.exe dans src-tauri/resources/node/
```

L'application est une coque **Tauri 2 / WebView2** (Rust) qui embarque un service Node pour le moteur.
L'installateur (~30 Mo) est produit par GitHub Actions (`.github/workflows/build-tauri.yml`) : il est
disponible dans l'artefact `Backin-Time-Windows-Tauri` de chaque exécution, et joint aux releases `v*`.

## Architecture

```
src/engine/    moteur sans dépendance : sauvegarde, navigation, restauration (testé)
src/main/      service Node : planification, réglages, commandes de l'interface (main.js)
src/sidecar/   lance main.js hors Electron : pont JSON avec la coque (fenêtre, icône, notifications, dialogues)
src-tauri/     coque Rust Tauri 2 (WebView2) : fenêtre, zone de notification, images, installateur NSIS
src/renderer/  interface (HTML/CSS/JS sans framework) ; mock-api.js = API fictive pour l'aperçu
assets/skins/  décors
test/          tests du moteur
```

### Format sur la clé USB

```
<clé>/Backin-Time/utilisateurs/<nom Windows>/
  objects/ab/ab12…        contenu de chaque fichier, nommé par son SHA-256 (jamais stocké deux fois)
  snapshots/<date>.json.gz  manifeste complet d'un instantané (arborescence + empreintes)
  snapshots/<date>.meta.json  résumé léger
```

Chaque instantané décrit l'arborescence complète à une date ; les fichiers sont dédupliqués par
leur contenu. Ce format ne dépend ni des hard links ni des droits NTFS : il fonctionne sur FAT32,
exFAT et NTFS. Un déplacement de fichier ne recopie rien. La clé n'est jamais modifiée en dehors
de son dossier `Backin-Time`.

### Garde-fous

- Un dossier source introuvable (disque réseau, OneDrive hors ligne) n'est pas traité comme une
  suppression massive : son état précédent est reconduit.
- Un fichier verrouillé ou illisible est ignoré (et signalé) sans interrompre la sauvegarde ;
  sa version précédente est conservée.
- Aucun chemin ne peut sortir de sa racine à la restauration (`..` refusé).
- Les fichiers restaurés sont écrits sous un nom temporaire puis renommés.

## Aperçu

| Maintenant | Voyage dans le temps |
|---|---|
| ![](docs/screens/1-maintenant.png) | ![](docs/screens/2-voyage.png) |
| **Assistant** | **Support absent** |
| ![](docs/screens/3-assistant.png) | ![](docs/screens/5-support-absent.png) |

*Captures de l'interface avec des données fictives.*

## Support de sauvegarde

Le support se désigne par sa **lettre de lecteur** (ex. `E:`). Seuls les clés USB et disques externes
sont proposés ; le disque système est refusé. Sans support externe branché, l'application l'indique
clairement et la sauvegarde comme la restauration sont impossibles. Le numéro de série du volume est
mémorisé : une autre clé qui reprendrait la même lettre n'est pas utilisée par erreur.

## Plusieurs utilisateurs sur le même poste

Chaque utilisateur Windows a son propre dossier sur le support (`Backin-Time/utilisateurs/<nom>`) : ses sauvegardes, sa purge et son verrou, sans rien partager avec les autres. Deux sessions ouvertes en même temps ne se gênent pas, et un utilisateur ne voit pas les sauvegardes d'un autre dans l'application.

- Une sauvegarde faite avant cette séparation est rattachée au **premier utilisateur qui ouvre le support** après la mise à jour.
- Sur un support **NTFS**, le dossier de l'utilisateur est protégé par des droits Windows : seuls cet utilisateur et le système y accèdent. Sur **exFAT/FAT32**, Windows ne gère pas de droits : la séparation est alors organisationnelle seulement.
- Les droits NTFS ne protègent ni contre un administrateur du poste, ni contre quelqu'un qui branche le support sur un autre ordinateur. Pour une vraie confidentialité, chiffrez le support (BitLocker To Go) ; un chiffrement propre à chaque utilisateur pourra être ajouté.

## Branchement et débranchement à chaud

- Clé branchée **après** le lancement : détectée en moins de 5 s, la sauvegarde démarre après 3 s
  (le temps que Windows monte le volume). Si Windows lui a donné une autre lettre, Backin-Time la
  retrouve grâce au numéro de série du volume et met la configuration à jour.
- Clé **arrachée** pendant une sauvegarde, une restauration ou un nettoyage : l'opération s'arrête
  net avec un message clair, aucun instantané incomplet n'est enregistré (l'instantané n'est écrit
  qu'à la toute fin, de façon atomique), les fichiers temporaires sont supprimés au prochain passage
  et les objets tronqués sont détectés (vérification de taille) puis réécrits. La sauvegarde reprend
  d'elle-même au rebranchement.

## Reconnaissance du disque de sauvegarde

Le disque est reconnu par son **numéro de série de volume** (chaque partition a le sien) et par l'**empreinte** du dossier de sauvegarde (un identifiant unique écrit dans `store.json`, mémorisé par l'application), pas par sa lettre. Une partition clonée, un disque vide ou une autre clé portant le même numéro de série ne sont jamais pris pour le bon. Si Windows lui donne une autre lettre, Backin-Time la retrouve en quelques secondes (sans PowerShell). Si un autre disque prend la lettre habituelle, il n'est jamais utilisé à la place : l'application l'indique et attend le bon disque.

## Disque externe chiffré (BitLocker)

Un disque BitLocker verrouillé est repéré (🔒) dans la liste des lecteurs. Un clic ouvre une fenêtre
d'aide : « Ouvrir la fenêtre de déverrouillage » lance l'invite de Windows, où l'utilisateur saisit
son **code PIN, son mot de passe ou sa clé de récupération** ; puis il clique sur **OK** et Backin-Time
vérifie que le lecteur est ouvert (sinon il le dit et on peut recommencer). Le code n'est saisi que dans
Windows : Backin-Time ne le voit ni ne l'enregistre. Si le disque de sauvegarde se verrouille ou est
rebranché verrouillé, la fenêtre principale l'indique avec un bouton « Déverrouiller… » et une
notification unique invite à agir ; la sauvegarde reprend dès que le disque est ouvert.
Les autres chiffrements (VeraCrypt…) ne sont pas détectés : le disque doit être monté avant d'être choisi.

## Corbeille

Une source « Corbeille » apparaît dans la liste des dossiers : à chaque sauvegarde, le contenu de la corbeille Windows est conservé, classé par emplacement d'origine. Pour récupérer un fichier supprimé par erreur, ouvrez « Corbeille », choisissez-le et cliquez sur **Restaurer** : il revient à l'endroit d'où il a été supprimé.

Si la corbeille a été vidée, remontez simplement plus loin dans le temps : soit une sauvegarde plus ancienne contient encore la corbeille avec le fichier, soit le fichier est visible dans son dossier d'origine (Bureau, Documents…) à une date antérieure à sa suppression. Pour garder la sauvegarde légère, les éléments de la corbeille sont reliés (liens physiques) sans copie quand c'est possible ; sinon la copie est plafonnée à 1 Go par sauvegarde.

## Favoris des navigateurs et accès rapide

Une source « Favoris et accès rapide » est ajoutée aux dossiers sauvegardés (désactivable dans les réglages). Avant chaque sauvegarde, Backin-Time en fait une copie de travail :

- **Edge, Chrome, Brave, Vivaldi, Chromium** : fichier `Bookmarks` de chaque profil, plus un export `favoris.html` importable dans n'importe quel navigateur ;
- **Firefox** : dernière sauvegarde interne des favoris (`bookmarkbackups`) et `places.sqlite` (copie au mieux si Firefox est ouvert) ;
- **Accès rapide de l'Explorateur** : fichiers de destinations automatiques/personnalisées, liste lisible `Acces-rapide.txt` et dossier « Liens ».

La restauration est **automatique** et ne pose aucune question : un clic sur « Restaurer » remet les favoris dans le profil de l'utilisateur (l'ancien fichier est gardé en `.avant-restauration`) et épingle de nouveau les dossiers de l'accès rapide. Les navigateurs concernés doivent être fermés ; sinon l'application vous le dit et attend.

## Fichiers ouverts

Backin-Time ne touche pas aux fichiers en cours d'utilisation : un fichier Office ouvert (présence de
`~$…`), verrouillé par Windows ou modifié depuis moins de 5 s est ignoré, sa version précédente est
conservée, et il est sauvegardé au passage suivant, une fois fermé. La lecture se fait en partage
(aucun blocage pour Word, Excel…) et chaque copie est vérifiée (le fichier ne doit pas avoir changé).

## Décors et fonds personnalisés

Le bouton **Décor** (en haut à gauche) ouvre une galerie : 11 décors fournis (Aurore, Lune, Nébuleuse,
Désert, Océan, Forêt, Tunnel du temps, Forêt féerique, Horloge mécanique, Cristal, Galaxie), une tuile **Mon image…** pour ajouter la vôtre (JPG, PNG ou BMP, au moins
800 × 450 px, 60 Mo max, 12 images au plus) et un curseur **Assombrir le fond** pour garder les
fenêtres lisibles. Une image ajoutée est copiée dans les données de l'application (réduite à 2560 px,
ré-encodée en JPEG) : le fichier d'origine peut être déplacé. La croix sur une tuile la supprime.

Ajouter un décor fourni : déposer l'image dans `assets/skins/` et ajouter une ligne à
`assets/skins/skins.json`.

## Chemin réseau, mise en attente et récupération

- **Où sauvegarder** : une clé USB / un disque externe, un **chemin réseau** (lettre de lecteur `Z:\Sauvegardes` ou chemin absolu `\\serveur\partage\Sauvegardes`), ou **les deux à la fois**. Un bouton « Tester la connexion » vérifie que le dossier est joignable et accessible en écriture.
- **Réseau perdu** : les sauvegardes continuent dans un dépôt d'attente local (`attente` dans les données de l'application). Seuls les fichiers nouveaux ou modifiés y sont copiés (comparaison avec le dernier état connu du réseau). Si le disque de l'ordinateur manque de place (moins de 2 Go), le dépôt d'attente passe sur le **support de réserve** désigné dans les réglages (disque externe).
- **Réseau revenu** : l'attente est renvoyée automatiquement, puis vidée. Avec clé **et** réseau, les deux dépôts sont remis à niveau dans les deux sens (seuls les instantanés plus récents que le dernier du dépôt cible sont copiés ; un instantané purgé volontairement n'est pas recopié).
- **PC remplacé, formaté ou HS** : à la première ouverture (« J'ai déjà des sauvegardes »), ou dans Réglages › Sécurité et récupération, indiquez la clé, le disque ou le chemin réseau. Backin-Time liste les sauvegardes trouvées (un dossier par utilisateur Windows), les relie à cette installation et remet vos dossiers dans le **profil de la session actuelle** (`C:\Users\ancien\…` devient `C:\Users\nouveau\…`). Si les droits NTFS d'une autre installation de Windows bloquent l'accès, « Reprendre les droits » demande l'accord de Windows (administrateur).
- **Code de réplication (facultatif)** : défini dans les réglages, il est exigé pour ouvrir ces sauvegardes depuis une autre machine ou une autre session Windows (empreinte `scrypt` dans `store.json`, jamais le code lui-même). Sans code, l'ouverture reste libre (les droits NTFS du support font alors foi). **Notez-le : sans lui, une autre machine ne peut pas ouvrir vos sauvegardes.**

## Interface et langues

L'interface est organisée pour laisser la fenêtre de l'explorateur occuper toute la hauteur de l'écran :

- **en haut à droite**, un groupe d'icônes : décor (fenêtre de choix du fond d'écran), langue (drapeau), réglages (engrenage) et quitter ;
- **à gauche**, un dock d'actions : Sauvegarder, Restaurer, Annuler (et la date affichée) ;
- **à droite**, la frise du temps : la date sélectionnée grossit nettement pour se distinguer des autres sauvegardes ; les deux flèches sont collées l'une à l'autre.

Langues : français, English, Deutsch, Español, Italiano, Português, Nederlands, Polski, Română et Magyar (hongrois). La langue de Windows est utilisée au premier lancement (anglais si elle n'est pas gérée), puis le choix est mémorisé. L'écran principal, l'assistant de première utilisation, les réglages, les fenêtres de restauration, de nettoyage, de déverrouillage et de choix du décor sont traduits ; les notifications Windows et le menu de l'icône de la zone de notification restent pour l'instant en français. Les traductions sont dans `src/renderer/i18n.js` et `src/renderer/i18n-dialogs.js` (la clé est le texte français ; un texte absent s'affiche en français).

## Plein écran et bouton Quitter

L'application s'ouvre en plein écran (immersif). Le bouton **Quitter** en haut à droite ferme la
fenêtre : Backin-Time continue en arrière-plan dans la zone de notification. Pour l'arrêter
complètement : clic droit sur l'icône → « Quitter Backin-Time ».

## Icône de la zone de notification

Grise : aucun support externe branché. En couleur : tout est prêt. Flèche circulaire qui tourne :
sauvegarde en cours (automatique ou non).
Un **double-clic** sur l'icône lance une sauvegarde et affiche une notification de confirmation ;
les sauvegardes automatiques n'affichent aucune notification, seulement l'animation.

## Installateur et signature

L'installateur affiche un diaporama d'aperçu de l'application. Il n'est **pas signé** : voir
[SIGNING.md](SIGNING.md) pour supprimer l'avertissement SmartScreen.

## Fonctionnement en arrière-plan

La croix ferme la fenêtre mais pas l'application : elle reste dans la zone de notification
(clic sur l'icône pour rouvrir, clic droit pour « Sauvegarder maintenant » ou « Quitter »).
La fenêtre étant réellement détruite, l'interface ne consomme plus ni mémoire ni CPU ; seul le
planificateur reste actif (un contrôle léger toutes les 60 s) et le processus tourne en priorité
« inférieure à la normale ». Avec « Lancer au démarrage de Windows », elle démarre directement
réduite dans la zone de notification.

## Consommation de ressources

- Fenêtre fermée : le moteur de rendu est détruit ; reste un processus léger avec un contrôle de la clé
  toutes les 5 s (un simple `stat`), en priorité « inférieure à la normale ».
- Interface ouverte et au repos : environ 0 % de processeur, 1 à 2 Mo de tas JavaScript (mesuré dans Chromium).
- Sauvegarde automatique : 2 copies en parallèle (4 pour une sauvegarde demandée à la main). Les petits
  fichiers sont copiés sans flux, ce qui a divisé par deux le coût processeur d'une première sauvegarde.
- Passage « rien de neuf » : environ 0,07 ms de processeur par fichier ; mémoire du moteur d'environ
  120 Mo au pic pour 40 000 fichiers.
- Miniatures de la galerie des décors : fichiers de 10 à 20 Ko, aucune image lourde décodée à l'ouverture.

(Mesures faites sous Linux avec des fichiers de test ; les chiffres sous Windows peuvent différer.)

## Purge et conservation

Les sauvegardes s'accumulent ; Backin-Time en supprime certaines pour libérer de la place
(Paramètres → « 4. Conservation et espace »).

- **Politique intelligente** (par défaut) : tout garder pendant 24 h, puis une sauvegarde par jour
  pendant 30 jours, une par semaine pendant un an, une par mois au-delà. La plus récente est
  toujours conservée.
- **Tout garder** : aucune suppression liée à l'ancienneté.
- **Âge maximal** (optionnel) : supprime ce qui a plus de 1, 2 ou 5 ans.
- **Libération automatique** (activée par défaut) : quand la clé est presque pleine, les plus
  anciennes sauvegardes sont supprimées jusqu'à retrouver de la place (au moins une est toujours gardée).
  Un nettoyage automatique tourne après une sauvegarde, au plus toutes les 6 h.
- **Nettoyer maintenant…** : aperçu (nombre de sauvegardes, espace libéré) puis confirmation.

Seuls les fichiers qui n'appartiennent plus à aucune sauvegarde conservée sont effacés. Un verrou
empêche une sauvegarde et une purge de tourner en même temps sur la clé. La suppression est irréversible.

## État du projet et suite

Version 0.9.0. Fait : sauvegarde incrémentale dédupliquée, instantanés, navigation dans le temps,
restauration (fichiers et dossiers, avec gestion des conflits), assistant de configuration,
planification, purge et conservation, décor Aurore.

À venir : décors supplémentaires et fonds personnalisés, copie des fichiers ouverts via VSS, chiffrement optionnel, détection des
renommages, vérification d'intégrité de la clé.

## Licence

[MIT](LICENSE).

## Politique de signature de code et confidentialité

- Les versions publiées sont compilées par GitHub Actions à partir de ce dépôt public, puis signées
  (une fois la signature en place) par le service de signature du projet. Aucune version signée n'est
  produite en dehors de ce workflow.
- Rôles : l'auteur du dépôt est seul « committer » et « approbateur » des signatures.
- **Confidentialité** : Backin-Time ne transmet aucune donnée à un serveur. Vos fichiers sont copiés
  uniquement vers le support externe que vous avez choisi ; aucune télémétrie, aucun compte, aucun accès réseau.
