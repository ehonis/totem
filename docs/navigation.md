# Navigation: where every page is

Every page has a way in from every screen size. None is dropped because a window is short:
what does not fit goes under **More**.

## Desktop: the rail

Top to bottom (`Rail` in `web/src/components/Shell.tsx`): the logo (Totems), Show chats while
the chats panel is hidden, the pages, **More**, then a foot with the AI usage pills, Inbox,
Settings and the version. The pages are Overview, Search, Chat, Productivity, Home, Analytics and
Messages (Home and Messages only once set up).

**More** is always there. Its menu lists, in this order:

1. the pages the window has no room for, in the rail's order;
2. Feed, Dev, Fleet, Money and Brain, which live there whatever the height (Feed and Money only
   once set up). They are `UNDER_MORE` in `web/src/App.tsx`, the place for any page opened too
   seldom to earn a slot;
3. notifications, the three quick panels and the terminal (`tools`). They used to hang off a round
   button at the page's bottom right, which covered whatever was under it.

It carries the rail's active mark while the page showing is one of its own (`aria-current`, and
its label says "More, Brain open"), the summed badge of the pages inside it, and a dot for
unread notifications while the chats panel, whose bell shows them, is hidden. Its place in
the Tab order is where it is drawn: after the pages, before the foot. Opening it focuses the
first page; Esc closes it and gives focus back. Every rail button's label also says what its
badge or dot shows ("More, Money open, 2 waiting"), because a label hides the badge inside the
button from a screen reader.

With that round button gone, the running-chats pill is the only thing in the page's bottom
right corner. It sits high enough (`chat.css`, `.vc-runs`) to clear the buttons of the chat's and
Messages' composers, open or folded; a layout test checks both at every width that places it
differently. On a new chat, whose composer is mid-page, the pill clears it but the opened list lies over it.

### What gives way on a short window

`web/src/components/railFit.ts` measures instead of using height breakpoints, since a title
strip, the window's own buttons, Show chats, one to three pills and an update button all
change the room there is:

1. The usage pills fold into the tightest provider with "+N" for the rest (`data-fold="pills"` on the rail,
   drawn by `chat/chat.css`; the panel they open is unchanged).
2. Only then do pages leave, from the end of the list, one at a time.

It runs before the first paint, and again when the rail's height, a pill or the set of pages
changes. `scripts/web-layout.test.ts` draws the real rail with every page at 1440x900,
1180x820, 1100x700 and two smaller windows, in a browser, the Mac app (with its strip and in full
screen) and the Windows app, and fails if a page is neither whole on the rail nor in More.

On a phone-width window the drawer (`MobileDrawer`) lists every page, Brain included.

Addresses, search, hotkeys (`g b` for Brain) and saved start pages do not depend on where a
page's button is.

## iPhone

The tab bar is iOS's own and holds four pages. The rest are in the drawer's **More** button, beside
Search: a system menu of Inbox, Totems, Fleet, Analytics, Brain, and Home, CLIProxy and Money
once they are set up, the open one ticked and the button lit (`mobile/src/shell/more.ts`;
its test fails when a page is in neither the tab bar, the drawer nor More). The Overview's app row leads to them too.

## Brain

Brain shows the owner's notes read-only. On the web (`web/src/components/BrainView.tsx`,
`web/src/brain/`) it is a list by folder, with a filter, beside a graph of how the notes connect.
A click on either opens the note over the graph, and Esc or × closes it. A click on a folder, a
person or a shared tag in the graph narrows the list to its notes. The list alone does everything
the graph does, so the keyboard needs only the list. In a narrow page (under 640px) the graph is
left out.

- The graph is drawn on a canvas. `layout.ts` settles the positions before the first picture, so
  nothing drifts: it is drawn again only when something changes. A move to a note glides, or jumps
  with reduced motion.
- `labels.ts` gives a dot a name only where the name fits without covering another name or dot.
  A dot without one shows its name and what it is on hover; zooming in makes room for more.
- A deleted or unreadable note says so in the reader, with the list still beside it.

On the phone (`mobile/src/features/brain/`) it is the same list without the graph, and a note
opens as a sheet. Both read `GET /api/brain`, and share `web/src/brain/notes.ts` (byte for byte at
`mobile/src/lib/brain/notes.ts`). A dashboard link to `/brain#<note>.md` opens the note.

`GET /api/brain/note?path=` serves Markdown inside the notes folder only (`search/notes.ts`): a
path that leaves it, or a symlink that leads out of it, is a 400, a missing note a 404 and one that
cannot be read a 422, and no answer names a path on the disk.

**Productivity's hub** draws its tools two by two (`hubRows` in `productivity/glance.ts`); with an odd
number the first takes a whole row, so no tile sits beside an empty place.

## The Overview

The top of the Overview (`web/src/components/OverviewView.tsx`,
`mobile/src/features/overview/OverviewScreen.tsx`) holds what needs the owner, then the app row.

**AI limits are one line**, however many logins are spent, and it opens Settings → Usage:
"Codex is at its limit · Claude and Grok Build have room". The words come
from `overview/limits.ts` (one file, byte for byte in the app) over the same pools as the pills:

- No line while nothing is limited. A login that is only running low is the pills' to show.
- Behind CLIProxy a spent login shows nothing while another can answer in its place. Logins
  picked by hand are counted ("1 of 2 Claude logins is at its limit").
- What still works comes next: "has room", or "has 12% left" under 25%. A provider with no reading
  is never said to have room: with nothing else to offer, the line says it has no reading yet, could
  not be read, or needs signing in again.
- It counts by the pool, so a hidden login that still serves is counted. It names the providers that
  are out and never says "every", since one it cannot see may still work.
- With nothing left to serve it says which is back first. The return time is given only then; until
  then the pills and Usage have it.

**The app row** repeats no button that is always in reach. On the desktop that leaves six: the four
Productivity tools, Activity and Skills, drawn 6, 3 or 2 across so no line is part full
(`scripts/web-layout.test.ts` checks every width). On the iPhone the row scrolls sideways and
leaves out what the tab bar and the drawer show (`features/overview/apps.ts`;
its test fails when it repeats one, or when a page or tool is missing).
