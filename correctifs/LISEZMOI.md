# Astralite - Correctifs

Petit mod client, sans code compilé, ajouté aux deux versions du pack.

- **Improvable Skills 3 (20.1.13)** : plantage à l'ouverture de l'inventaire créatif quand Maj est enfoncée.

Après une modification, refaire le fichier puis le pack (`jar` vient du JDK) :

    jar --create --file mods-maison/astralite-correctifs-1.0.0.jar -C correctifs META-INF -C correctifs pack.mcmeta
    npm run pack

Pour ne plus distribuer ce mod, vider `clientExtras` dans `tools/pack.config.json`.