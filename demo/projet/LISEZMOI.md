# Atelier Garance

Atelier Garance est un petit atelier fictif qui fabrique des carnets et des crayons. Ce dossier sert de projet d'exemple pour la démo publique d'un bureau dans le navigateur. Toutes les données sont inventées : les clients, les villes, les quantités et les journaux ne désignent aucune personne ni aucune entreprise réelle. Le courriel de contact est `contact@example.org`.

## Contenu du dossier

```
LISEZMOI.md
config.toml
donnees/commandes.json   # 40 commandes de 2026
donnees/stock.csv        # en-tête et 30 articles en stock
donnees/atelier.db       # base SQLite
journaux/serveur.log     # 200 lignes, avec ERREUR et AVERTISSEMENT
notes/plan.md
notes/idees.md
src/total.js             # calcul des totaux en centimes
```

## Six commandes à essayer

Chaque programme s'installe d'abord, depuis le Store ou avec `install bmd`.

1. Afficher le plan de production en Markdown :

```bash
bmd notes/plan.md
```

2. Compter les commandes :

```bash
bjq 'length' donnees/commandes.json
```

3. Lister les commandes en attente :

```bash
bjq '[.[] | select(.statut == "en attente")] | map(.id)' donnees/commandes.json
```

4. Trouver les erreurs du journal :

```bash
bgrep 'ERREUR' journaux/serveur.log
```

5. Compter les lignes et les octets du stock :

```bash
bwc donnees/stock.csv
```

6. Voir la répartition des commandes par statut :

```bash
bsqlite donnees/atelier.db "SELECT statut, COUNT(*) AS nombre FROM commandes GROUP BY statut;"
```
