# Backups

For whoever runs an installation.

- [What seotools does by itself](#what-seotools-does-by-itself)
- [Keep a copy somewhere else](#keep-a-copy-somewhere-else)
- [Before an update](#before-an-update)
- [Restore a backup (SQLite)](#restore-a-backup-sqlite)
- [PostgreSQL](#postgresql)

A backup of the database is not the whole installation. Keep **your secrets** too
(`BETTER_AUTH_SECRET`, `SETTINGS_ENCRYPTION_KEY` if you set it, and the `.env` or the environment
of your platform), somewhere protected and apart from the database copies. Saved secrets (SMTP
password, API keys, request credentials) can only be read with the same
`SETTINGS_ENCRYPTION_KEY`, or the same `BETTER_AUTH_SECRET` when that one is unset. A backup
cannot give you back a lost key.

## What seotools does by itself

With **SQLite** (the default), the worker makes verified copies of the database. An administrator
manages them in **Administration → Backups**:

- **Schedule**: every day (the default), every week, or off. A scheduled backup is due when the
  last successful scheduled one is a day or a week old; there is no time of day to choose.
- **Backups to keep**: 1 to 30 successful ones, 3 by default, scheduled and manual together.
  Older ones are deleted only after a newer backup has succeeded, so lowering the number deletes
  nothing until the next one.
- **Back up now**, a table of the backups with **Download** and **Delete**, and the reason of each
  failed one.

The copies are in `backups`, next to the database file: **`/data/backups`** in the image. They are
named `seotools-<date>-<time>.db`, in UTC.

**How each one is made.** SQLite's online backup copies the whole database, including what is
still in its write-ahead log, while the app keeps reading and writing: the copy is the database as
it was at one moment. It is then checked (`PRAGMA quick_check`, which finds damaged pages and rows
that break their constraints, but does not compare every index with its table) and its migration
history is read. Only then does it get its name. A copy that fails any step is deleted and recorded
as failed with the reason. The one difference with the database is that the job that was making the
copy is not in it. Each file is a complete database on its own, with no `-wal` or `-shm` beside it.

**Disk space.** Before starting, seotools requires free space of 1.2 times the database (with its
write-ahead log) plus 100 MB, and records "not enough free disk space" otherwise. Keeping 3 backups
takes about **3 times the size of the database**, and room for one more while a new one is being
made. **Administration → Backups** shows the database size, the free space and an estimate for the
number you choose. While the copy is being made the write-ahead log of the database grows with
whatever is written meanwhile.

**Security.** A backup holds every password hash, session and encrypted secret. The directory is
`0700` and each file `0600`, readable only by the user the app runs as. Only administrators can
download one. seotools never sends a backup anywhere.

**What it deletes.** Only files it made and still has a record of, under the recorded name and
size. Any other file in the directory stays, including backups whose record was lost, as after a
restore. (It also removes its own unfinished `*.db.partial` files left by a stopped worker.)
A backup whose file is gone or has changed is shown as such, does not count towards the number
kept, and cannot be downloaded. Deleting one removes only its entry: a changed file stays on the
server.

**When it does not work.** **Administration → Status** warns, while scheduled backups are on, when
the last scheduled one failed or none has succeeded in two days (two weeks if weekly). A failed
scheduled backup is tried again after six hours. `/api/health` does not report backups.

`SEOTOOLS_PAUSE_AUTOMATION=true` (staging copies) stops scheduled backups; **Back up now** still
works.

**Split deployments.** The web app serves the files and the worker writes them, so with SQLite both
containers must mount the same `/data` volume, on the same machine, as they already must to share
the database.

## Keep a copy somewhere else

The automatic backups are **on the same disk as the database**. They protect you from a bad update,
a mistake or a damaged database; they do not survive losing the disk, the volume or the server.
Copy them elsewhere regularly: download one from **Administration → Backups**, or copy them from
the server.

With Docker Compose:

```bash
docker compose cp seotools:/data/backups ./seotools-backups
```

With plain Docker or Dokploy, on the server that holds the volume:

```bash
docker cp <container>:/data/backups ./seotools-backups
```

Platform tools that back up the whole `/data` volume (such as Dokploy's Volume Backups) now include
`/data/backups`, so their size grows accordingly. The copies in `backups` are consistent; a copy of
the live `seotools.db` taken while the app runs may not be.

## Before an update

Choose **Back up now**, wait for it to show as **Verified** and **download it**. It is the way back
to the version you run now. Backups made after updating are copies of the updated database, which
older images refuse, and with 3 kept they replace the older ones within days. (Versions before 0.11
have no Backups page: see [updating.md](updating.md#backups-and-restore).)

## Restore a backup (SQLite)

Restoring is done outside the app, with it stopped, by `restore.mjs`, which ships in the image.
Everything written after the backup was made is lost.

Before you start:

- Use an image of **the same version as the one that made the backup, or a newer one** (versions
  0.11 or later have `restore.mjs`). The table of backups shows the version. An older image refuses
  a backup from a newer one, and changes nothing.
- Set **the same `SETTINGS_ENCRYPTION_KEY`** (or `BETTER_AUTH_SECRET` when that is unset) as when
  the backup was made.
- Leave room on the volume for two more copies of the database while it runs.

In every case the command does the same, in this order:

1. Copies the backup beside the database and **checks that copy**: it must be a whole SQLite
   database (its size is what its header says, `PRAGMA quick_check` answers `ok`) with a seotools
   migration history that this image knows.
2. **Refuses when it cannot get SQLite's exclusive lock on the database.** A running seotools holds
   a lock that stops it, idle or not. That lock is all this step sees: a program that has the file
   open and holds none, because it has not read it yet for instance, goes unnoticed. **Stop
   seotools and every other program that uses the file first.**
3. Copies the **current database**, with what is still only in its write-ahead log, into a new
   `before-restore-<date>-<time>` folder beside it, and checks that copy. The folder is `0700` and
   the file `0600`.
4. Only then puts the backup in the database's place, in one step.

**Nothing else may touch the database folder while the restore runs**: the command needs it to
itself. Just before replacing, it checks that the database is still the same file and that no
`-wal`, `-shm` or `-journal` file has appeared or changed beside it, and replaces nothing otherwise.
These checks catch some interference, not all of it.

With separate web and worker containers, stop both, and any other tool you have connected to the
database. A failure ends in one of two ways, and the message says which: the restore replaced
nothing, or it did not finish. **Do not start the app after either**: read the message, correct what
it names and run the same command again. Run each block as a whole, with its `&&`: the app starts
only if the restore worked.

### With Docker Compose

A backup that is on the volume. Replace the file name with the one you want:

```bash
docker compose stop seotools &&
docker compose run --rm --no-deps --entrypoint node seotools \
  /app/worker/dist/restore.mjs /data/backups/seotools-20260101-031500.db &&
docker compose up -d seotools
```

A file you downloaded. Your shell reads it, so it does not matter who owns it on your machine
(`-T` lets it through):

```bash
docker compose stop seotools &&
docker compose run --rm --no-deps -T --entrypoint node seotools \
  /app/worker/dist/restore.mjs - < seotools-20260101-031500.db &&
docker compose up -d seotools
```

A new server, where seotools has never started. The command refuses to restore where there is no
database unless you say this is such a case, so that a wrong volume or `DATABASE_URL` cannot pass
for a successful restore. It also refuses if a `-wal`, `-shm` or `-journal` file of an earlier
database is there without it: move those files to another folder first, and keep them, since they may
hold that database's last writes.

```bash
docker compose run --rm --no-deps -T --entrypoint node seotools \
  /app/worker/dist/restore.mjs --new-installation - < seotools-20260101-031500.db &&
docker compose up -d seotools
```

Do not use `docker cp` or `cp` to put a database in place: the old `-wal` file left beside it would
be applied to it.

### With plain Docker, or Dokploy

Do not type the name of a volume: Docker creates an empty one for a name it does not know. These
commands take **the volume, the image, `DATABASE_URL` and `DATABASE_DIALECT` (when it is set) from
the application's own container**. The line with `sed` adds nothing when it is not set: leave it
without quotes. Set
`container` to its name or id (`docker ps -a` lists it, stopped or not). On a new server, create or
start the application once first, so that its container exists.

A backup that is on the volume:

```bash
container=NAME-OF-THE-CONTAINER &&
docker stop "$container" &&
docker run --rm --volumes-from "$container" \
  -e "$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container" | grep '^DATABASE_URL=')" \
  $(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container" | sed -n 's/^DATABASE_DIALECT=/-e DATABASE_DIALECT=/p') \
  --entrypoint node "$(docker inspect --format '{{.Image}}' "$container")" \
  /app/worker/dist/restore.mjs /data/backups/seotools-20260101-031500.db &&
docker start "$container"
```

A file you downloaded (`-i` lets it through):

```bash
container=NAME-OF-THE-CONTAINER &&
docker stop "$container" &&
docker run --rm -i --volumes-from "$container" \
  -e "$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container" | grep '^DATABASE_URL=')" \
  $(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container" | sed -n 's/^DATABASE_DIALECT=/-e DATABASE_DIALECT=/p') \
  --entrypoint node "$(docker inspect --format '{{.Image}}' "$container")" \
  /app/worker/dist/restore.mjs - < seotools-20260101-031500.db &&
docker start "$container"
```

To restore with a different image from the container's (going back to an earlier version, for
instance), put that image in place of `"$(docker inspect … '{{.Image}}' …)"`.

In **Dokploy**, stop and start the application in Dokploy instead of the `docker stop` and
`docker start` lines, and take `container` from `docker ps -a` on the server while it is stopped.
These commands have not been tried on Dokploy.

### After restoring

Check that you can sign in and that the domains and crawls you expect are there. Sessions are as
they were when the backup was made. **Administration → Backups** lists the backups that the
restored database knew about: some of their files may be gone ("File missing"). Files it does not
know about, **including the one you restored**, are not listed, and seotools never deletes them;
copy or remove them yourself.

The schedule counts from the last scheduled backup the restored database records, even if its file is
not on this server. If that is less than a day (or a week) old, no scheduled backup is made until
then: choose **Back up now** if you want one at once.

**To undo a restore**, restore the copy it kept, whose path it printed
(`/data/before-restore-<date>-<time>/seotools.db`), with the same commands.

Each `before-restore-…` folder holds a whole database, with its password hashes and secrets. Once you
are sure you will not need one, delete **that folder only, by its name**: take the one the command
printed. **Do not delete the others without looking.** Each restore keeps what it replaced, so an
earlier folder may hold the only copy of your data from before the incident: after restoring twice,
the second folder holds what the first restore put there, and the first one what you had before.

```bash
docker compose exec seotools rm -r /data/before-restore-20260101-031500
```

With plain Docker: `docker exec "$container" rm -r /data/before-restore-20260101-031500`.

### When a restore was killed

A restore that was stopped halfway (the machine restarted, you pressed Ctrl+C) leaves the database
either as it was or already restored, never half written. (With `--replace-damaged`, stopping it just
before the end can leave the damaged database without its `-wal`: the `before-restore` folder has
both.) It can leave two things:

- **Its lock**, `.seotools-restore.lock` beside the database. The next restore stops and says so,
  since only you can tell whether the other one is still running. Make sure none is, remove the file
  and run the restore again:

  ```bash
  docker compose run --rm --no-deps --entrypoint rm seotools /data/.seotools-restore.lock
  ```

  With plain Docker: `docker run --rm --volumes-from "$container" --entrypoint rm <image> /data/.seotools-restore.lock`.

- **A hidden folder** `.before-restore-<date>-<time>.partial` (`ls -a` shows it): the copy of the
  current database that it had not finished. **It is incomplete: do not restore from it.** A copy
  only gets the name `before-restore-…` once it is whole and checked. The next restore names the
  folder and leaves it; delete it by its name once your data is back.

### When the current database is damaged

If the current database cannot be copied intact, the command stops and replaces nothing. To restore
all the same, with the app stopped, add `--replace-damaged` before the file: the current files are
then kept byte for byte in the `before-restore` folder. **A database that damaged may not be lockable
at all, so the command cannot tell whether anything is using it: make sure nothing is.** When there
is a `-wal` or `-journal` file beside the database and SQLite cannot read the database's header (or
the file is empty), the command does not even open it: opening it would write that log into the file
and delete the log.

With a custom `DATABASE_URL`, the command restores the database it names, and keeps the
`before-restore` folder beside it. With PostgreSQL it does nothing: see below.

## PostgreSQL

With PostgreSQL the database lives outside the app, so seotools makes no backups and schedules
none: **Administration → Backups** only explains this. Use `pg_dump`, or your platform's database
backups (Dokploy can back up the databases it runs on a schedule).

```bash
pg_dump -Fc --no-owner --file="seotools-$(date -u +%Y%m%d).dump" "$DATABASE_URL"
```

Use client tools of the server's major version or newer, check that the command exits successfully
before trusting the file, and keep it somewhere protected: it holds password hashes and encrypted
secrets. To restore, stop seotools, create a **new, empty database** and load the dump into it:

```bash
pg_restore --no-owner --exit-on-error --dbname="$NEW_DATABASE_URL" seotools-20260101.dump
```

Point `DATABASE_URL` (`DATABASE_URL_DOCKER` in Compose) at it, keep the same keys, and start an
image of the same version or a newer one. Commands for a database that runs in a container are in
[updating.md](updating.md#postgresql).
