# Debugging guide

## Bugs that really happened while building this

### 1. `does not provide an export named 'default'`

- **Where:** `fuzzer/targets.js` and `fuzzer/fuzz.js`, first line
- **Cause:** Most tutorials write `import fc from 'fast-check'`. Version 5 removed the default export.
- **Fix:** `import * as fc from 'fast-check'`

### 2. `fc.check` no longer exists

- **Where:** `fuzzer/fuzz.js`, function `check`
- **Cause:** Also removed in version 5. The remaining `fc.assert` throws a text message, but we need the result as data.
- **Fix:** A small plugin with `onAllRunsComplete` that hands the result over.
- **Lesson for 1 and 2:** When a tutorial does not work, check the version you installed. The file `node_modules/<name>/lib/*.d.ts` shows what really exists.

### 3. Missing password

- **Where:** `api/db.js`
- **Symptom:** `Access denied for user 'root'@'localhost' (using password: NO)` with a long stack trace.
- **Cause:** There was no `.env` file.
- **Fix:** The message now says to check `.env`.

### 4. MySQL 8 refused the login although the password was right

- **Where:** `api/db.js`, `connection`
- **Symptom:** `Server requested authentication using caching_sha2_password, which needs the server's RSA public key …`
- **Cause:** The current `mysql2` driver no longer fetches that key over an unencrypted connection, because someone on the network could replace it and steal the password.
- **Fix:** Allow it only when MySQL is on the same computer. For any other host, use encryption.
- **Lesson:** Do not just switch a security check off because a forum says so. First find out when it is safe.

### 5. XAMPP's MySQL started and then stopped

- **Where:** the MySQL server itself, not this project
- **Symptom:** `connect ETIMEDOUT`, and XAMPP showed `MySQL shutdown unexpectedly`. The server log ended at `Server socket created` without ever reaching `ready for connections`.
- **Cause:** Some of the server's system tables were damaged. `aria_chk` reported `roles_mapping.MAI is not a Aria table`.
- **Fix:** After a full backup of the `data` folder, only the damaged system tables were replaced with the clean copies in XAMPP's `mysql/backup` folder. The project databases were not touched.
- **Lesson:** Read the last lines of the server log before changing code. Stop MySQL in XAMPP before shutting down the computer.

## The hardest parts to debug

### Failures that come and go (`fuzzer/fuzz.js`, `repeats`)

This is the hardest part of the project. A race depends on timing, so the same requests may pass four times and fail the fifth. While shrinking, a scenario that happens to pass looks "fixed", and fast-check stops too early. In one real run the smallest example still contained a useless request, `move 1 from #1 to #1`.
**How to handle it:** Every scenario is replayed 5 times. For smaller examples use `--repeats 20`. It is slower but steadier.

### Is it a race or a broken checker? (`fuzzer/linearizable.js`)

If the checker is wrong, it reports races that do not exist, and the output looks just as convincing.
**How to check:** Take the printed example and go through all orders by hand on paper. With two or three requests that takes a minute. `tests/linearizable.test.js` does this for four known cases.

### Deadlocks (`api/transaction.js`)

With `SERIALIZABLE`, two buyers can block each other. MySQL cancels one with `ER_LOCK_DEADLOCK`. That is normal and must be retried from the beginning, including the `SELECT`. Repeating only the last statement would use old data.
**How to look inside:** Run `SHOW ENGINE INNODB STATUS` in MySQL and read the section "LATEST DETECTED DEADLOCK".

### A pool that is too small hides bugs (`api/db.js`, `connectionLimit`)

Tested with `connectionLimit: 1`: the buggy `read-committed` and `repeatable-read` versions suddenly look correct. A transaction keeps its connection until the end, so with one connection the transactions run one after another. The version without a transaction still fails, because its single statements can mix. If the fuzzer suddenly finds nothing, check this number first.

## Common problems

| Message | Meaning |
|---|---|
| `Cannot reach MySQL … ECONNREFUSED` | MySQL is not running. Start it in the XAMPP Control Panel, or in Windows Services if you installed MySQL itself. |
| `Cannot reach MySQL … ETIMEDOUT` | MySQL started but does not answer. Restart it and read the end of its error log (see bug 5). |
| `Access denied … using password: YES` | The password is wrong. With XAMPP's default settings it must be empty. |
| `Access denied … using password: NO` | Your MySQL has a password. Write it in `.env`. |
| `npm.ps1 cannot be loaded` | PowerShell blocks scripts. Use the Command Prompt (`cmd`) instead. |
