# Atelier Garance

Atelier Garance is a small fictional workshop that makes notebooks and pencils. This folder is the sample project for the public demo of a desktop in the browser. All the data is made up: the customers, orders, quantities and logs do not refer to any real person or company. The contact address is `contact@example.org`.

## What is in this folder

```
README.md
config.toml
data/orders.json     # 40 orders from 2026
data/stock.csv       # a header and 30 items in stock
data/workshop.db     # SQLite database
logs/server.log      # 200 lines, with ERROR and WARNING
notes/plan.md
notes/ideas.md
src/total.js         # adds up totals in cents
```

## Six commands to try

Each program must be installed first, from the Store or with `install bmd`.

1. Show the production plan, written in Markdown:

```bash
bmd notes/plan.md
```

2. Count the orders:

```bash
bjq 'length' data/orders.json
```

3. List the pending orders:

```bash
bjq '[.[] | select(.status == "pending")] | map(.id)' data/orders.json
```

4. Find the errors in the log:

```bash
bgrep 'ERROR' logs/server.log
```

5. Count the lines, words and bytes of the stock file:

```bash
bwc data/stock.csv
```

6. See how many orders have each status:

```bash
bsqlite data/workshop.db "SELECT status, COUNT(*) AS number FROM orders GROUP BY status;"
```
