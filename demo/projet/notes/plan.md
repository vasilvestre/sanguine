# Plan de production - printemps 2026

L'atelier Garance prépare la collection de printemps. Ce plan couvre les carnets et les crayons jusqu'à la fin du mois de mai.

## Objectifs

- Fabriquer 400 carnets A5 pointillés.
- Assembler 1 200 crayons graphite HB et 2B.
- Réapprovisionner les accessoires dont le stock passe sous le seuil d'alerte.
- Tester un nouveau papier recyclé sur le carnet de poche.

## Calendrier

| Semaine | Lot | Quantité | Responsable |
|---|---|---|---|
| S12 | Carnets A5 pointillés | 120 | Atelier découpe |
| S13 | Crayons graphite HB | 600 | Atelier crayons |
| S14 | Carnets A6 lignés | 150 | Atelier reliure |
| S15 | Contrôle qualité et expédition | tous les lots | Expédition |

## Suivi des commandes

La répartition par statut, dans la base `donnees/atelier.db` :

```sql
SELECT statut, COUNT(*) AS nombre FROM commandes GROUP BY statut;
```

## Points de vigilance

1. Vérifier le taux d'humidité de la colle avant reliure.
2. Compter les lots de crayons par paquets de 12.
3. Mettre à jour `donnees/stock.csv` après chaque production.
