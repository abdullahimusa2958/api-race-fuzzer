# API Race Fuzzer

A tool that attacks an Express + MySQL shop and bank with thousands of random, simultaneous requests. It finds **race conditions** and prints the smallest example that proves each one.

```
purchase / repeatable-read: smallest failing example
  start:   {"stock":1,"sold":0}
  request: buy 1 -> 201 accepted
  request: buy 1 -> 201 accepted
  end:     {"stock":0,"sold":2}
  No one-at-a-time order of these requests can give this result.
```

One item in stock, sold twice, inside a proper transaction at MySQL's default isolation level.

## Results

`npm run demo` tests six ways to write a purchase and five ways to write a transfer:

| Strategy | Purchase | Transfer | Why |
|---|---|---|---|
| No transaction | Race found | Race found | Two requests read the same stock before either writes |
| Transaction, `READ COMMITTED` | Race found | Race found | A plain `SELECT` takes no lock |
| Transaction, `REPEATABLE READ` (MySQL default) | Race found | Race found | A plain `SELECT` reads a snapshot and takes no lock |
| Row lock (`SELECT … FOR UPDATE`) | None found | None found | The second request waits for the first |
| `SERIALIZABLE` with retry | None found | None found | Collisions become deadlocks, which are retried |
| Check inside the `UPDATE` | None found | – | One statement leaves no gap |

Each fixed version survived about 2,000 requests in 100 random scenarios. The buggy ones were caught within the first 6 scenarios. Counts vary a little from run to run. Tested with MySQL 8.0 and with MariaDB 10.4 (the database in XAMPP) and 10.11.

**The lesson:** a transaction alone does not prevent race conditions. You need a lock, a single atomic statement, or `SERIALIZABLE` with retries.

## How it works

```mermaid
flowchart LR
  A[Invent a random<br/>scenario] --> B[Reset MySQL]
  B --> C[Send all requests<br/>at once]
  C --> D[Read the final<br/>state from MySQL]
  D --> E{Could any order<br/>explain this?}
  E -- yes --> A
  E -- no --> F[Race found:<br/>shrink and report]
```

The interesting part is the question "could any order explain this?" (`fuzzer/linearizable.js`).

If requests run at the same time, any order is acceptable. But there must be **at least one** order that, run one by one, gives exactly the answers and the final database state we saw. The checker searches through the possible orders using a tiny model of the correct rules. If none fits, the requests interfered with each other. This property is called **linearizability**.

It catches more than a simple rule like "stock is never negative". For example, it also notices a customer who was refused although there was stock.

After finding a failure, [fast-check](https://fast-check.dev) **shrinks** it: it removes requests and lowers numbers as long as the failure remains.

## Run it

You need [Node.js](https://nodejs.org) 22.12 or newer and MySQL 8 running on your computer. XAMPP works too: click Start next to MySQL in its control panel.

1. Copy `.env.example` to a new file called `.env`.
2. Write your MySQL password after `MYSQL_PASSWORD=`. With XAMPP's default settings, leave it empty.
3. Run:

```
npm install
npm run db:setup
npm run demo
```

> **Warning:** the fuzzer deletes and overwrites rows in the `race_fuzzer` database. Never point it at a database you care about.

| Command | What it does |
|---|---|
| `npm run demo` | Tests every strategy (about 25 seconds) |
| `npm run fuzz -- --target purchase --strategy row-lock --runs 1000` | Tests one strategy thoroughly |
| `npm run fuzz -- --strategy read-committed --seed 42` | Uses the same random scenarios each time |
| `npm start` | Starts only the API on port 3002 |
| `npm test` | Runs all tests, including "the fuzzer must catch every buggy version" |

## Limits

- **"None found" is not a proof.** Testing can show that a bug exists, never that there is none.
- **A seed repeats the scenarios, not the timing.** The same seed can need a different number of tries.
- Scenarios have at most 8 requests, because the number of possible orders grows very quickly with each one.
- API and database run on one computer. A real network would add other timings.

## More

- [Every line of code explained](docs/CODE_EXPLAINED.md)
- [Bugs found while building, and the hard-to-debug parts](docs/DEBUGGING.md)
