# Threadwell

A small CRM you run yourself: contacts, companies and deals, linked together, with a full history of who changed what.

**Status:** early version (0.4.2). **Licence: to be decided.** Until a `LICENSE` file is added, nobody else has permission to use, copy or share this code.

## Why Threadwell

Every customer relationship is a thread. It starts with a hello and runs through calls, quotes, meetings, a deal won or lost, and whatever comes next.

That thread is easily cut into pieces: some in an inbox, some in a spreadsheet, some only in one person's memory. When that person is away, everyone else is back to "remind me what we agreed?"

The name is two words for putting that right:

- **Thread:** people, companies, deals and conversations stay tied together, in order, so you can follow a relationship back to where it began.
- **Well:** a place your whole team can keep coming back to and drawing from. It sits on your own ground, because you run it yourself.

Read as one instruction, it is also the job: thread well, and keep the line to each customer unbroken.

## What it does

- Contacts, companies and deals, with search, filters, sorting, and links between them
- Your own fields on every record type (text, money, dates, choices and more)
- Open deals as a ledger, grouped by stage, month or owner, with totals and cells you edit in place
- Deal pipelines you can edit, also as a drag-and-drop board, with time spent in each stage and a flag on slow deals
- One box (Ctrl+K) that finds any record and runs common commands
- A timeline on every record: notes, calls, emails you sent elsewhere, meetings, tasks, and every field change
- CSV import that matches people by email and companies by domain, and CSV export
- Two-step sign-in, limits on guessing, and a list of recent sign-ins for administrators
- People, teams you can rename and remove, and roles, with separate see, edit and archive rights for each record type

## What it does not do yet

Sending email, forms, automation, tickets, quotes and payments, reports beyond the home page, merging duplicates, password reset by email, a public API with keys, and AI agents.

## Run it with Docker

```sh
cp .env.example .env    # then fill in POSTGRES_PASSWORD and APP_DB_PASSWORD
docker compose up -d --build
docker compose logs app    # shows the setup code
```

Open http://localhost:3000 and enter the setup code to create the administrator.

**To put it on the internet, follow [docs/deploy.md](docs/deploy.md), or [docs/deploy-shared.md](docs/deploy-shared.md) if the server already runs something else.**

Docker finds your data by the name of the folder the app is in. Renaming the folder later makes the app start empty, as if new, until you change the name back.

The database and its users are still called `commonbook`, the app's working name before 0.4.1. Nobody sees that in the app, and changing it would put existing data at risk for no gain.

### Upgrading from 0.3

Back up first: `docker compose exec -T db pg_dump -U commonbook -Fc -f /tmp/before.dump commonbook`, then `docker compose cp db:/tmp/before.dump .`
Keep your `.env`, add a line `APP_DB_PASSWORD=` with a new long random password, and run `docker compose up -d --build`. Records, people and passwords are kept.

## Run it without Docker

You need Node 22.18 or later and PostgreSQL 16 or later. The database user must be allowed to create roles.

```sh
npm ci
npm run build
createdb commonbook
DATABASE_URL=postgres://user:password@localhost/commonbook npm start
```

The database is set up on first start, and the setup code is printed in the terminal. To look around with made-up data, run `npm run seed` against an empty database before starting. It prints the sign-in to use.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://localhost/commonbook` | Where the database is. `PGHOST` and the other standard variables also work. |
| `HOST` | `127.0.0.1` | Address to listen on. Docker uses `0.0.0.0` inside the container. |
| `PORT` | `3000` | Port to listen on |
| `SECURE_COOKIES` | `false` | Set to `true` when served over HTTPS |
| `SETUP_CODE` | random | Needed to create the first administrator. Printed in the log until then. |
| `ALLOW_SIGNUP` | `false` | `true` lets any visitor create a separate account, without a setup code. Accounts cannot see each other's data. |
| `TRUST_PROXY` | `false` | Set to `true` only behind your own reverse proxy, or to how many there are if more than one |
| `RUN_MIGRATIONS` | `true` | `false` when `npm run migrate` is run separately, as Docker does |
| `APP_DB_PASSWORD` | none | When migrating, creates the limited database sign-in `commonbook_app` with this password |

### Limit the database sign-in

Docker does this for you. Without Docker, run `APP_DB_PASSWORD=... npm run migrate` as the database owner, then start the server with `RUN_MIGRATIONS=false` and a `DATABASE_URL` that signs in as `commonbook_app`. A break-in through the web server then cannot take over PostgreSQL.

## Working on the code

```sh
npm run dev        # server on port 3000, restarts on change
npm run dev:web    # web app with live reload, passes API calls to the server
npm run typecheck
TEST_DATABASE_URL=postgres://user:password@localhost/commonbook_test npm test   # as a PostgreSQL superuser
SETUP_CODE=... npm run test:e2e   # walks through a freshly started, empty install in Chrome
npm run test:screens   # checks every demo screen at desktop, laptop, tablet and phone sizes
```

The tests erase the database they are pointed at.

- `server/` is a Fastify API. `records.ts` holds the core; `permissions.ts` decides who can do what.
- `server/migrations/` holds the database structure. Add a new numbered file for each change and leave old ones alone.
- `auth.ts` handles signing in, `totp.ts` the six-digit codes and `limits.ts` the limits on guessing. `test/security.test.ts` holds attacks that must keep failing.
- `web/src/` is the React app. [docs/design.md](docs/design.md) explains the look and how it adapts to each screen size.

The app ships the Schibsted Grotesk typeface (SIL Open Font License) and Lucide icons (ISC licence).

Every request runs as a restricted database role, `crm_app`, that can only see one account's rows, so a mistake in a query cannot show one account's data to another. That role can add history but not change it. Signing in uses another, `crm_auth`, that cannot see records at all.
