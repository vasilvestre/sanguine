# Production plan - spring 2026

Atelier Garance is getting its spring collection ready. This plan covers notebooks and pencils until the end of May.

## Goals

- Make 400 dotted A5 notebooks.
- Assemble 1,200 graphite pencils, HB and 2B.
- Restock the accessories that fall below their alert level.
- Try a new recycled paper in the pocket notebook.

## Schedule

| Week | Batch | Quantity | Team |
|---|---|---|---|
| W12 | Dotted A5 notebooks | 120 | Cutting |
| W13 | Graphite pencils HB | 600 | Pencils |
| W14 | Lined A6 notebooks | 150 | Binding |
| W15 | Quality check and shipping | all batches | Shipping |

## Following the orders

Orders by status, from the `data/workshop.db` database:

```sql
SELECT status, COUNT(*) AS number FROM orders GROUP BY status;
```

## Watch out for

1. Check the moisture of the glue before binding.
2. Count pencil batches in packs of 12.
3. Update `data/stock.csv` after each production run.
