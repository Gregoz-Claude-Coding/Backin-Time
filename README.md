# FilesTimer

Une « machine à remonter le temps » pour Windows, dans l'esprit de Time Machine :
FilesTimer sauvegarde vos dossiers personnels (Bureau, Documents, Téléchargements, Images…)
sur une clé USB, puis vous laisse **revenir dans le temps** pour retrouver un fichier supprimé,
déplacé ou modifié.

L'interface imite l'Explorateur Windows posé devant un décor (aurore boréale pour l'instant).
La molette fait défiler les sauvegardes : on la pousse vers l'avant pour remonter dans le temps,
vers l'arrière pour revenir au présent.

## Utilisation

1. Au premier lancement, choisissez la clé USB, les dossiers à sauvegarder et la fréquence.
   La première sauvegarde démarre aussitôt.
2. Ensuite FilesTimer sauvegarde en arrière-plan (icône dans la zone de notification) à intervalle
   régulier, et dès que la clé est rebranchée. Seuls les fichiers nouveaux ou modifiés sont copiés.
3. Pour récupérer quelque chose : ouvrez FilesTimer, remontez dans le temps (molette, flèches ou
   frise de droite), ouvrez le dossier voulu, sélectionnez les fichiers, puis **clic droit › Restaurer**
   ou bouton **Restaurer**. Ils reviennent à leur emplacement d'origine ; « Restaurer vers… » permet
   de les déposer ailleurs. Si un fichier du même nom existe déjà, vous choisissez : remplacer, garder
   les deux ou ignorer.

Raccourcis : `↑` / `↓` changent de date, `Ctrl+A` sélectionne tout, `Échap` désélectionne.

## Développement

```
npm install
npm test          # moteur de sauvegarde (Node pur, sans Electron)
npm start         # lance l'application (Electron)
npm run preview   # interface seule dans un navigateur, avec données fictives (http://localhost:5173)
npm run dist      # installateur Windows (dist/), à lancer sous Windows
```

L'installateur est aussi produit par GitHub Actions (`.github/workflows/build.yml`) : le fichier
`FilesTimer-Setup-*.exe` est disponible dans les artefacts de chaque exécution.

## Architecture

```
src/engine/    moteur sans dépendance : sauvegarde, navigation, restauration (testé)
src/main/      processus principal Electron : fenêtre, zone de notification, planification, IPC
src/renderer/  interface (HTML/CSS/JS sans framework) ; mock-api.js = API fictive pour l'aperçu
assets/skins/  décors
test/          tests du moteur
```

### Format sur la clé USB

```
<clé>/FilesTimer/
  objects/ab/ab12…        contenu de chaque fichier, nommé par son SHA-256 (jamais stocké deux fois)
  snapshots/<date>.json.gz  manifeste complet d'un instantané (arborescence + empreintes)
  snapshots/<date>.meta.json  résumé léger
```

Chaque instantané décrit l'arborescence complète à une date ; les fichiers sont dédupliqués par
leur contenu. Ce format ne dépend ni des hard links ni des droits NTFS : il fonctionne sur FAT32,
exFAT et NTFS. Un déplacement de fichier ne recopie rien. La clé n'est jamais modifiée en dehors
de son dossier `FilesTimer`.

### Garde-fous

- Un dossier source introuvable (disque réseau, OneDrive hors ligne) n'est pas traité comme une
  suppression massive : son état précédent est reconduit.
- Un fichier verrouillé ou illisible est ignoré (et signalé) sans interrompre la sauvegarde ;
  sa version précédente est conservée.
- Aucun chemin ne peut sortir de sa racine à la restauration (`..` refusé).
- Les fichiers restaurés sont écrits sous un nom temporaire puis renommés.

## État du projet et suite

Version 0.1. Fait : sauvegarde incrémentale dédupliquée, instantanés, navigation dans le temps,
restauration (fichiers et dossiers, avec gestion des conflits), assistant de configuration,
planification, décor Aurore.

À venir : décors supplémentaires et fonds personnalisés, politique de conservation (purge des
vieux instantanés), copie des fichiers ouverts via VSS, chiffrement optionnel, détection des
renommages, vérification d'intégrité de la clé.
