# The Tasks page (web)

Productivity → Tasks in the dashboard answers one question: what needs doing now. It is
one grouped list beside a detail pane, built for a keyboard and a mouse; the iPhone app
draws the same list its own way (`mobile/AGENTS.md`).

Code: `web/src/components/TodosView.tsx` (the page and its keys),
`web/src/todos/useTaskBoard.ts` (data and every change), `TaskRow.tsx`, `TaskPane.tsx`,
`QuickAdd.tsx`, `TaskMenus.tsx`, `Menu.tsx`, `todos.css`. The grouping, ordering, date
words and quick-add parser are the shared pure modules `web/src/todos/{board,format,parse,types}.ts`,
mirrored byte for byte to `mobile/src/lib/todos/`.

## The list

- **Header**: "Tasks", a live line (`2 overdue · 4 today · 3 done today`), search (`/`),
  `New task` (focuses the quick-add line) and a "…" menu: Select tasks, Snoozed rows (with
  a task sheet), Archive, Recycle bin (with their counts), Group by folder, read the task sheet again, Task settings.
- **Folders.** Every task is filed under one of the owner's chat projects or the folders
  inside them (`folderId` on the task, a chat project id), or under none, which every
  client calls **Personal**. They replaced Personal/Ventures and venture tags (migration
  013; see "From areas to folders" below). A chat card in the chats panel names its linked
  task, and a change in either place shows in the other at once (`web/src/todos/bus.ts`).
- **Scope chips**: All, Personal (the unfiled), one per top-level project with something
  open in it (its own tasks, its folders' tasks and sheet rows filed there), and the task
  sheet by its own name (only once it is set up), each with its open count. A project
  with folders in use gets a second row: "All in <project>" and one chip per folder
  (`web/src/todos/byFolder.ts`).
- **Quick add**: the line at the top. `parseQuickAdd` turns "Renew passport fri p1 #home"
  into a title plus due date (and a time of day: "fri morning", "tonight"; see Time of
  day), priority and folder, shown as chips under the line; a chip's
  × keeps the word as text. `#folder` takes a project's or folder's name, the name run
  together (`#worknorthwind`), its path (`#Work - Northwind / r+d`) or a whole word of a
  project's name (`#northwind`); a word that fits several folders stays text. Looking at a
  folder's chip, the new task is filed there unless another `#folder` is typed.
  Enter adds through `POST /api/todos/board` (the canonical shape; words typed after the sent
  text while it is out stay on the line as the next task, and a line edited any other
  way is left as it is), keeps focus on the
  line, and scrolls to and flashes the new row, widening the scope or clearing the search
  only if the task falls outside them.
- **Groups** come from `buildList(todos, sheetItems, { now })`: Today first, then everything
  not due today: Overdue (its own red heading), Upcoming, No date (`SECTION_ORDER`), with sticky
  headings and counts; the keyboard walks them in that order, and the summary pane's tiles
  read Today, Overdue, Done today. Then Completed (today) folded at the foot, and Snoozed
  (sheet rows only, with when the next one is back) above it when one is snoozed. "Group by folder" (the "…" menu) draws one
  group per folder instead, projects in the chats panel's order with each folder after its
  project, then Personal, keeping the day order (Today, Overdue, Upcoming, No date) inside each (`groupByFolder`). Which folds
  are open, the scope and the grouping are kept per browser (`totem.tasks.view`).
- **Rows** are about 40 px: a check circle, the title, and right-aligned marks drawn only
  when they say something: the due word unless the group already says it (`dueText`), a
  P1–P3 flag (nothing for P4), the folder (its icon and path; not for Personal, nor where the
  chip or the group heading already says it), repeat, a note count, and the GitHub issue link
  with its live open/closed state (`GET /api/todos/issue-states`). A due-date button appears
  on hover and on keyboard focus. At phone width the marks drop under the
  title, as the app draws them.
- **Sheet rows** (the read-only task sheet, `docs/task-sheet.md`) sit in the same groups,
  with the sheet's mark where a task has its check circle (its name, the feed's `title`
  or "Task sheet", is in the mark's tooltip), and snooze and open-in-sheet buttons. The
  mark turns into a check on hover: pressing it, `x` or Space marks the row done **for the
  owner only**, and `s` snoozes it; both are kept in Totem and never written to the sheet
  (`docs/task-sheet.md` → Done and snooze, for you only). A snoozed row waits in the
  Snoozed fold and a done one in Completed, where its check puts it back. Their flag keeps the
  sheet's word and takes the colour of what it means beside a task's: one mapping,
  `sheetAsTaskPriority` in `board.ts`, ranks, filters and colours them on the web and
  in the app: High as P2 (amber), Medium as P3 (blue), Low in the P3 band but muted. Their "In Progress" shows only
  in the pane: a task is open or done. In every scope that shows sheet rows, a failed
  read with no rows yet ("its rows are missing") or rows kept from an earlier read while
  the latest failed ("showing rows read at …") is said once,
  quietly, at the top of the list with Try again; "nothing assigned to you" is said in
  the sheet's own scope, and a sheet that is not set up is offered once, in the summary.

## Changing a task

- **Complete** with one click on the circle, `x` or Space. The row stays a beat, checked,
  then leaves for Completed; a toast offers Undo. The keyboard cursor moves on to the next
  row at once, so `x x x` finishes three in a row; whenever a row leaves the list (done,
  binned, rescheduled into another group, a sheet row snoozed) the cursor and focus stay at its place,
  and a pane showing that task follows to the same row. A pane showing another task stays put. A repeating task with a due date
  rolls its next occurrence on the bridge whatever it links (`rollsOnCompletion`; nothing
  owns completion), so it reads the next one in and says when it is due instead of
  offering Undo (`afterDone`): reopening would leave two copies.
- **Select tasks** (the "…" menu) acts on many at once. Done's Undo reopens only the
  tasks it finished that did not roll (never one already done before); the toast says how
  many repeating tasks rolled to their next date.
- **Tasks are not snoozed.** A task with a due date already says when it matters, so
  snoozing was removed: move the due date instead. The bridge refuses a write that
  sets `snoozedUntil`, and a bulk `snooze`, with `TASK_SNOOZE_REMOVED` (400); one that only
  clears it, as older clients send, is ignored. The `snoozed_until` column stays, unread, so
  a task snoozed before is simply open again. Only a sheet row is snoozed (next paragraph).
- **Not doing** and **delete** (Delete/Backspace) offer Undo too.
- **The pane** opens the selected row on the right (Enter or a click) and follows the
  keyboard cursor. Everything saves as it changes, with no Save button: title (Enter or
  leaving the field), description, Due, Priority, Folder (the chats panel's folder picker,
  with Personal first), Repeat, the issue link (`PUT /api/todos/:id/issue-link`),
  notes (composer on top, newest first; an unsent note is kept per task until sent), the
  chats linked to the task with New chat, the T3 Code threads working on it
  (`docs/task-t3-threads.md`), related tasks, and Chat about this. Esc in the title
  or description puts the saved text back and saves nothing. A refused change puts back
  only the fields it touched, names them in the toast, and never draws over a later edit. A sheet row opens
  read-only with Open in sheet, except its Folder, which files it (`PUT /api/chat/task-folders/<row id>`), and its
  check and Snooze, which are the owner's own (`POST /api/todos/sheet/mark`). With nothing selected the pane is today's summary and the
  keys. Below ~1100 px the pane slides over the list; at phone width it fills the screen.
- **Archive and recycle bin** open in the pane from the "…" menu and are read only then;
  a task opened from either is shown read-only there, with Unarchive or Restore;
  the page counts them from the board's `counts`, never by downloading them. Retention
  (archive hour, archive age, recycle-bin purge) is in Settings → Tasks.

## Time of day

A due date may carry a part of the day: Morning, Midday (lunch) or Night (`dueWhen`, the
`due_when` column, migration 014). It is not a clock time on purpose: it orders a day's
tasks (morning, midday, night, then any time that day: `compareListItems` in `board.ts`,
`byDue` in `work/groups.ts` for the chats panel, and `sort=due` on the bridge) and
reads after the day ("Today · Morning", "Tomorrow · Night"; under Today's heading only
"Morning"), and nothing turns late at a set hour. An overdue task shows only its day. Web and
iPhone rows draw the mark from one rule (`dueMark` in `format.ts`).

It belongs to its date (`todos/service.ts`): a new date keeps it, clearing the date clears
it, and one sent with no date is refused (`DUE_WHEN_REQUIRES_DUE_DATE`, 400). A repeating
task rolls to the same part of its next day. The clients pick it under "Time of day" in
every due menu (web: the row's `d`, the pane, a task's card; iPhone: the task page's Due row
and the composer's due chip), where one picked on an undated or overdue task lands on today
(`dueChange` in `format.ts`). Quick add reads it after a date ("tomorrow morning", "fri
night", "nov 5 in the evening", "today at lunch"), before one ("at noon tomorrow", "at lunch
on fri"), and on its own as today's ("tonight", "this morning", "this evening", "at lunch",
"at noon"); a bare "lunch" stays in the title, and a dismissed chip keeps all its words as
text.
Agents set it with `dueWhen` on `totem_tasks_create`/`totem_tasks_update` (`tasks__*`).

## Sub-tasks

A task can have sub-tasks, one level deep (`parentId`, the `parent_id` column, migration
015): a sub-task has none of its own, and a task with sub-tasks cannot itself become one
(`SUBTASK_DEPTH`). A sub-task is always filed in its parent's folder: filing it, moving the
parent, or a create that names another folder all end there, and a patch that tries to move
only the sub-task is refused (`SUBTASK_FOLDER`), so the web shows a sub-task's folder without
a picker (task card, pane) and its right-click menu has no Move to. Every task carries `subtasks`, its parts
counted as `{ total, done }` (null with none; binned ones are not counted).

- **Finishing** a parent finishes its open sub-tasks with the same outcome (done or not
  doing), and they do not roll: a repeating sub-task rolls only when finished on its own,
  and its next occurrence stays under the parent. Reopening a parent reopens the sub-tasks
  finished with it (the same `completedAt`), not one checked off on its own before, so
  Undo is one reopen. An open sub-task under a finished or archived parent (reopened, added,
  moved under it, restored or unarchived on its own) brings the parent back. Bulk
  operations do the same as the single calls.
- **Archive and the recycle bin** take a parent's sub-tasks with it; restoring the parent
  brings back the ones that went with it (same timestamp; archiving or binning it again
  keeps the first time), and a sub-task restored on its
  own whose parent is gone stands alone. The archive sweep never takes a sub-task alone
  while its parent is on the list: it waits and goes with the parent, at the same moment.
  A bulk operation handles parents before their sub-tasks, whatever order the ids came in.
- **Follow-up** (`POST /api/todos/:id/follow-up`, `followUp` in `todos/service.ts`, one
  write, `todo.follow-up` in the action log): adds a new task beside the one named. If the
  task has a parent, the new one joins it; if it already has sub-tasks, the new one goes
  under it; otherwise the task is **wrapped**: a new parent is made in its place (its
  folder, area and position) with the task as its first sub-task and the new one as its
  second. `completeOriginal` finishes the named task (never the parent). A wrapped parent
  is titled with `parentTitle` when one is sent; without it, it starts with the task's own
  title and the bridge names it in the background (`nameTaskGroup` in `bridge.ts`, the
  chat-title model over `todos/group-name.ts`'s prompt), only while the title is still the
  placeholder, so a rename by the owner wins.
- **On the page** a sub-task sits indented under its parent (`withSubtasks` in `board.ts`,
  shared with the app): a family is placed by its soonest open due day, its sub-tasks
  ordered as any list is; a finished sub-task goes to Completed and one whose parent is
  finished stands alone. A parent's row shows its count ("1/3"). The pane names a sub-task's
  parent ("Part of …") and lists a task's sub-tasks with their checks and an add line; a
  task's card does the same, with New chat on each sub-task.
- **Chats panel**: once a task or any of its sub-tasks has a chat in play, the whole family is
  drawn among the chats, every open sub-task under its parent, with or without a chat
  (`familiesOf` in `web/src/work/subtasks.ts`). In the Tasks card a sub-task is under its
  parent's row when both are listed, under the soonest due day of the two (`nestSections`),
  else it names its parent where the folder goes. The composer's task strip names a sub-task's parent before its title.
- **From a chat**: `$sub` (also `$follow`, `$next`) or the strip's Follow-up button turns
  the composer into a follow-up's line, in a started chat or a new one for the task (which
  then starts on the follow-up; docs/chat.md → Follow-ups with `$sub`).
- **Agents** set `parentId` on `totem_tasks_create`/`totem_tasks_update` (`tasks__*`); null
  takes a task out. A chat linked to a sub-task or a parent is told the family in its
  `LINKED TASK.` block, with the chats and T3 Code threads on the parent and on each part, so its agent can read the earlier chat
  (`totem_chats_read`).
- The iPhone app reads the shared files, so its list keeps a sub-task next to its parent;
  it does not draw the indent, the count or the follow-up line yet.
- **Rolling back** to a release before migration 015 opens the database and ignores
  `parent_id`, so families stop cascading. Changes made while rolled back are not put right
  on upgrading again: a parent moved or finished then leaves its sub-tasks where they were. A JSON export (format 4) taken
  with sub-tasks carries the column, which only a release with migration 015 restores, as
  with `folder_id` (013) and `due_when` (014) before it.

## Snooze options

A sheet row's snooze menu (the Tasks page's row and pane, the chats panel's task rows, a
row's card, and the iPhone app's cards, sheet row page and drawer) offers Settings → Tasks ›
Snooze options, then a picked time. Tasks themselves are not snoozed. The defaults are
This afternoon (13:00), This evening (17:30), Tomorrow (9:00), In 3 days (9:00) and In a week
(9:00). A time today that has passed, or is under a minute away, is left out, so at 14:00 the
menu starts at 5:30 PM and at 18:00 at tomorrow. A menu is worked out when it opens, on the
clock rather than the page's minute tick, and a time that passed while it was open is refused
with a toast. The editor (web and app) is the chat one's (`docs/chat.md` → Settled and
snoozed): *in* a while, *at* a time today, tomorrow or on a weekday, or *Days ahead* (in N
days at a time, 2 to 30), each with its wake time as it would be now; up
to eight; Reset puts the defaults back. The list is stored with the task preferences
(`snoozePresets` in `todo_preferences`, `GET`/`PATCH /api/todos/preferences`): null, on every
install that never edited it, is the defaults; a bad list is refused whole
(`INVALID_PREFERENCE`, 400) with nothing else in the patch saved, and one broken by hand in
the database reads as the defaults. Days are stepped on the calendar, never by 24 hours.

## From areas to folders

Tasks used to be Personal or Ventures with a venture tag. Migration 013 adds `folder_id`
(NULL = Personal); the bridge's `adoptTaskFolders` runs once per install (marker
`foldersAdopted` in `todo_preferences`): a task the chats panel had filed in
`data/task-folders.json` takes that folder, and a Ventures task takes the top-level project
named like its venture tag (`folderAdoption` in `todos/folders.ts`); everything else is
Personal. `area` and `venture_tag` stay in the database and the API for older clients and
exports, and nothing draws them; the agent tools neither show nor take them, and refuse one
that is sent (`RETIRED_FIELD`), as they do the status `doing`. The bridge refuses a `folderId` that is not an existing
chat project in use (`UNKNOWN_FOLDER`; an archived one counts as gone). A task filed in a
project or folder that is archived later keeps its `folderId` and reads as Personal until
Settings → Archive restores it (projects are never deleted; `refileFolder` is left for a
caller that needs it). Agents read and set the folder by
name (`totem_tasks_list`, `totem_tasks_create`, `totem_tasks_update`; `totem_tasks_list_folders`
lists the folders), and a task an agent creates from a chat in a project lands in that
project and is linked to the chat (`docs/chat.md` → Linked tasks).

## Keys

The list is one tab stop (a roving focus over its rows).

| Key | Does |
|---|---|
| `j` / `k`, ↓ / ↑, Home / End | Move between rows (the pane follows when open) |
| `x`, Space | Complete or reopen (select mode: select); on a sheet row, done for you or back |
| `d` / `p` | Due date / priority menu (a task) |
| `s` | Snooze menu (a sheet row; a task is not snoozed) |
| `n` | The quick-add line (New task), from anywhere on the page |
| `m` | Open the row with the note composer focused |
| `g t t` | The quick-add line, from anywhere in the dashboard |
| Enter | Open the row in the pane |
| `o` | Open a sheet row in the sheet, or a task's issue |
| Delete / Backspace | Move to the recycle bin (Undo) |
| Esc | Close the pane, leave select mode, clear the search |
| `/` | Search |

The Completed and Snoozed headings are buttons: Space or Enter there toggles the fold
and never acts on the row under the cursor. The keys also work from a control inside a row
(its select box, an issue link), except Space and Enter, which stay that control's. Page keys stand down while a dialog (Settings) is open over the page. Menus take focus when they open, move with ↑/↓ (or `j`/`k`), pick with Enter, and give
focus back when they close.
