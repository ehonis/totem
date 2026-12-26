# Goals, Journal and Recs: where the old data is

Totem had goals, a voice journal and a recommendations ledger. Their pages were removed in #554;
their routes, agent tools, jobs, prompts, notifications and search entries in #555. **Nothing they
stored was deleted.** No code reads or writes it any more, with two exceptions noted below.

| What | Where |
|---|---|
| Goals, their steps, metrics and links | Tables `goals`, `goal_metrics` and `goal_links` in `data/todos.db` |
| Recommendations, decisions and outcomes | Table `recs` in `data/todos.db` |
| Journal entries, settings and any audio still kept | `data/journal/` (one JSON file per entry in `data/journal/entries/`). Kept recordings are no longer cleared on a schedule: delete them yourself if you want the space |
| What the journal's digests wrote | The notes repo (`data/brain`), habits and tasks, like anything else there |
| How far the nightly recorder ingest had read | `data/journal-ingest-state.json` |
| Your edits to the removed skills | `data/skills/goals-review/`, `journal-ingest/` and `voice-journal-ingest/`; no longer listed or run |
| The removed jobs' past runs | The run history, unchanged. The jobs themselves are dropped from `data/jobs.json` (`retiredIds`) |

The four tables are still part of the task database: every migration that made them stays, and
`node todos/cli.ts backup`, `export` and `restore` carry every row. The export format did not
change.

To read them, use any SQLite client on a copy or a backup:

```sh
node todos/cli.ts backup
sqlite3 -readonly data/todos.db "SELECT title, period_type, period_start, completed_at FROM goals"
```

The exceptions:

- **An old Weekly Wrapped** whose suggestions were filed as recommendations reads their decision
  from `recs`, read-only (`oldDecision` in `feed/wrapped/wrapped.ts`). New suggestions keep theirs
  in `data/feed.db`.
- **A restore** writes the tables back from an export.

## Older iPhone apps

An app built before #554 still has the three pages. For one release `http/retired.ts` answers it:
reads get empty lists, writes a `410 GONE` with a sentence to show, and
`POST /api/recs/:id/decision` still accepts or declines a Weekly Wrapped suggestion, as an
approval route. The same file tells an agent that calls a removed tool that it is gone. Its
header lists what to delete with it.

## What stayed

Dictation in chat (whisper.cpp, `chat/transcribe.ts`, set up with `scripts/install-whisper.sh`;
its settings keep their `JOURNAL_` names so an existing `.env` still works) and the Plaud meeting
ingest.
