// Runs one read-only SQL query in its own process, so a runaway query can be killed.
import { DatabaseSync } from "node:sqlite"
let input = ""
for await (const chunk of process.stdin) input += chunk
const { file, sql, limit = 200 } = JSON.parse(input)
const show = v => (v instanceof Uint8Array ? `<blob ${v.length} octets>` : typeof v === "bigint" ? v.toString() : v)
let out
try {
  const db = new DatabaseSync(file, { readOnly: true })
  const st = db.prepare(sql)
  st.setReadBigInts(true)
  st.setReturnArrays?.(true)
  const columns = st.columns().map(c => c.name)
  const rows = []
  let more = false
  for (const row of st.iterate()) {
    if (rows.length >= limit) { more = true; break }
    rows.push((Array.isArray(row) ? row : columns.map(c => row[c])).map(show))
  }
  out = { columns, rows, more }
} catch (e) { out = { error: e.message } }
process.stdout.write(JSON.stringify(out))
