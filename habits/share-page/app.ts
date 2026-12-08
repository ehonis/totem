// A friend's page for habits the owner shares with them (habits/share-http.ts).
// A classic script (no imports or exports) with no dashboard code: it is served to
// someone with no Totem account, under /share/ only, as /share/_/app.js with its
// types stripped (no build step; tsconfig.json here checks it). Text from the
// server is only ever set as textContent, never as HTML.

// Safari's flag for a page opened from the Home Screen.
declare global { interface Navigator { standalone?: boolean } }
;(function () {
  'use strict'

  // ---- pure day logic (also loaded by habits/shares.test.ts) ----------------

  function addDays(date, n) {
    var p = date.split('-').map(Number)
    return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10)
  }
  function weekday(date) {
    var p = date.split('-').map(Number)
    return new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()
  }
  // Monday-start week and calendar month, as the dashboard counts them.
  function periodStart(habit, date) {
    if (habit.cadence === 'monthly') return date.slice(0, 8) + '01'
    if (habit.cadence === 'weekly') return addDays(date, -((weekday(date) + 6) % 7))
    return date
  }
  function periodTotal(habit, days, date) {
    var from = periodStart(habit, date)
    var t = 0
    for (var d = from; d <= date; d = addDays(d, 1)) t += days[d] || 0
    return t
  }
  function doneOn(habit, days, date) {
    return habit.cadence === 'daily' ? (days[date] || 0) >= habit.target : (days[date] || 0) > 0
  }
  // Days in a row, ending today, or yesterday while today is still open.
  function streak(habit, days, today) {
    if (habit.cadence !== 'daily') return 0
    var d = doneOn(habit, days, today) ? today : addDays(today, -1)
    var n = 0
    while (doneOn(habit, days, d)) { n++; d = addDays(d, -1) }
    return n
  }
  // The day the big button is for: a night habit is often ticked the next morning,
  // so before noon it is last night until last night is done.
  function primaryDay(habit, days, today, hour) {
    var y = addDays(today, -1)
    if (habit.when === 'night' && hour < 12 && !doneOn(habit, days, y)) return y
    return today
  }
  function nextCount(habit, count) {
    if (habit.cadence !== 'daily' || habit.target <= 1) return count > 0 ? 0 : 1
    return count >= habit.target ? 0 : count + 1
  }
  // The day the page opens on: last night when every card would start there, else today.
  function startDay(habits, today, hour) {
    var y = addDays(today, -1)
    if (!habits.length) return today
    for (var i = 0; i < habits.length; i++) if (primaryDay(habits[i], habits[i].you, today, hour) !== y) return today
    return y
  }
  // A picked day stays inside the days the friend can change (the page may stay open
  // past midnight, and the window moves with it).
  function clampDay(day, from, today) {
    if (!day || day > today) return today
    return day < from ? from : day
  }
  var logic = { addDays: addDays, periodTotal: periodTotal, doneOn: doneOn, streak: streak, primaryDay: primaryDay, nextCount: nextCount, startDay: startDay, clampDay: clampDay }
  if (typeof globalThis !== 'undefined') globalThis.ShareLogic = logic
  if (typeof document === 'undefined' || !document.body || !document.body.dataset.token) return

  // ---- the page ------------------------------------------------------------

  var token = document.body.dataset.token
  var base = '/share/' + token
  var root = document.getElementById('app')
  var state = null
  var busy = {}
  // The day every card shows, picked with the day bar or by tapping a square.
  var selected = null
  // Notes being typed, by "<habit>:<date>", until the server has them; with each
  // one's save timer, the save in flight, and what the card says about it.
  var drafts = {}
  var noteTimers = {}
  var noteSaving = {}
  var noteAgain = {}
  var noteStatus = {}
  var NOTE_MAX = 500
  // A week: the days a friend can change, at a size a thumb can hit.
  var STRIP = 7
  var DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string | null, text?: unknown): HTMLElementTagNameMap[K] {
    var n = document.createElement(tag)
    if (cls) n.className = cls
    if (text !== undefined && text !== null) n.textContent = String(text)
    return n
  }

  function api(path: string, body?: unknown): Promise<any> {
    return fetch(base + path, body === undefined ? { cache: 'no-store' } : {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      // A note saved as the page goes away still arrives.
      keepalive: true,
    }).then(function (r) {
      return r.json().catch(function () { return {} }).then(function (j) {
        if (!r.ok) throw new Error(j.error || ('Something went wrong (' + r.status + ')'))
        return j
      })
    })
  }

  function dayName(date, today, when) {
    if (date === today) return when === 'night' ? 'Tonight' : 'Today'
    if (date === addDays(today, -1)) return when === 'night' ? 'Last night' : 'Yesterday'
    var p = date.split('-').map(Number)
    return new Date(Date.UTC(p[0], p[1] - 1, p[2])).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' })
  }
  // How a button names the day: "today", "last night", "Tuesday".
  function dayPhrase(date, today, when) {
    var name = dayName(date, today, when)
    return date === today || date === addDays(today, -1) ? name.toLowerCase() : name
  }
  // The `when` every shown habit shares, so the day bar can say "Tonight".
  function sharedWhen() {
    var w = state.habits.length ? state.habits[0].when : 'any'
    for (var i = 1; i < state.habits.length; i++) if (state.habits[i].when !== w) return 'any'
    return w
  }
  function longDate(date) {
    var p = date.split('-').map(Number)
    return new Date(Date.UTC(p[0], p[1] - 1, p[2])).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
  }
  function cadenceWords(h) {
    var times = h.target === 1 ? '' : h.target + '× '
    if (h.cadence === 'weekly') return (times || 'Once ') + 'a week'
    if (h.cadence === 'monthly') return (times || 'Once ') + 'a month'
    if (h.when === 'night') return times ? times + 'every night' : 'Every night'
    return times ? times + 'a day' : 'Every day'
  }

  // Heroicons 20/solid chevron-left and chevron-right, the glyphs the dashboard's day
  // switcher uses (copied, since this page loads nothing but its own files).
  var CHEVRONS = {
    left: 'M11.78 5.22a.75.75 0 0 1 0 1.06L8.06 10l3.72 3.72a.75.75 0 1 1-1.06 1.06l-4.25-4.25a.75.75 0 0 1 0-1.06l4.25-4.25a.75.75 0 0 1 1.06 0Z',
    right: 'M8.22 5.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06-1.06L11.94 10 8.22 6.28a.75.75 0 0 1 0-1.06Z',
  }
  function chevron(side) {
    var ns = 'http://www.w3.org/2000/svg'
    var svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 20 20')
    svg.setAttribute('width', '20')
    svg.setAttribute('height', '20')
    svg.setAttribute('fill', 'currentColor')
    svg.setAttribute('aria-hidden', 'true')
    var path = document.createElementNS(ns, 'path')
    path.setAttribute('fill-rule', 'evenodd')
    path.setAttribute('clip-rule', 'evenodd')
    path.setAttribute('d', CHEVRONS[side])
    svg.appendChild(path)
    return svg
  }

  var toastTimer = null
  function toast(text) {
    var t = document.querySelector('.toast') || document.body.appendChild(el('div', 'toast'))
    t.textContent = text
    t.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(function () { t.classList.remove('show') }, 3500)
  }

  function log(habit, date, count) {
    var key = habit.id + ':' + date
    if (busy[key]) return
    busy[key] = true
    // Shown at once, then replaced by what the server kept.
    if (count > 0) habit.you[date] = count
    else delete habit.you[date]
    render()
    api('/log', { habitId: habit.id, date: date, count: count }).then(function (next) {
      state = next
    }, function (e) {
      toast(e.message)
      return load()
    }).then(function () { busy[key] = false; render() })
  }

  function stats(habit, days, today) {
    if (habit.cadence === 'daily') {
      var s = streak(habit, days, today)
      return s ? s + '-day streak' : 'No streak yet'
    }
    var n = periodTotal(habit, days, today)
    return n + ' of ' + habit.target + (habit.cadence === 'weekly' ? ' this week' : ' this month')
  }

  // A row of the last week's squares. Tapping one picks that day for every card.
  function strip(habit, days, notes, who) {
    var row = el('div', 'strip')
    row.setAttribute('role', 'group')
    row.setAttribute('aria-label', who + ', last ' + STRIP + ' days')
    var today = state.today
    for (var i = STRIP - 1; i >= 0; i--) {
      var d = addDays(today, -i)
      var count = days[d] || 0
      var full = doneOn(habit, days, d)
      var pickable = d >= state.editFrom
      var cell = el(pickable ? 'button' : 'span', 'cell' + (full ? ' full' : count ? ' part' : '') + (d === today ? ' today' : '') + (d === selected ? ' sel' : '') + (notes[d] ? ' noted' : '')) as HTMLButtonElement
      cell.style.setProperty('--c', habit.color)
      var label = who + ', ' + longDate(d) + ': ' + (full ? 'done' : count ? count + ' of ' + habit.target : 'not done') + (notes[d] ? ', with a note' : '')
      cell.setAttribute('aria-label', label)
      cell.title = label
      if (pickable) {
        cell.type = 'button'
        if (d === selected) cell.setAttribute('aria-current', 'date')
        ;(function (date) { cell.addEventListener('click', function () { pick(date) }) })(d)
      }
      if (full) cell.appendChild(el('span', 'tick', '✓'))
      row.appendChild(cell)
    }
    return row
  }

  function pick(date) {
    var next = clampDay(date, state.editFrom, state.today)
    if (next === selected) return
    flushNotes()
    selected = next
    render()
  }

  // The day bar, as on the dashboard's Habits page: the day, "Today" to jump back,
  // and a step back or forward through the week the friend can change.
  function dayBar() {
    var today = state.today
    var bar = el('nav', 'daybar')
    bar.setAttribute('aria-label', 'Day')
    var title = el('div', 'daybar-title')
    title.appendChild(el('h2', null, dayName(selected, today, sharedWhen())))
    title.appendChild(el('p', 'muted', longDate(selected)))
    bar.appendChild(title)
    if (selected !== today) {
      var back = el('button', 'daybar-today', 'Today')
      back.type = 'button'
      back.setAttribute('aria-label', 'Back to today')
      back.addEventListener('click', function () { pick(today) })
      bar.appendChild(back)
    }
    var prev = el('button', 'daybar-step')
    prev.type = 'button'
    prev.setAttribute('aria-label', 'Previous day')
    prev.title = 'Previous day'
    prev.disabled = selected <= state.editFrom
    prev.appendChild(chevron('left'))
    prev.addEventListener('click', function () { pick(addDays(selected, -1)) })
    var next = el('button', 'daybar-step')
    next.type = 'button'
    next.setAttribute('aria-label', 'Next day')
    next.title = 'Next day'
    next.disabled = selected >= today
    next.appendChild(chevron('right'))
    next.addEventListener('click', function () { pick(addDays(selected, 1)) })
    bar.appendChild(prev)
    bar.appendChild(next)
    return bar
  }

  // ---- notes -----------------------------------------------------------------

  function habitById(id) {
    for (var i = 0; i < state.habits.length; i++) if (state.habits[i].id === id) return state.habits[i]
    return null
  }

  function paintStatus(key) {
    var node = document.querySelector('[data-note-status="' + key + '"]')
    if (node) node.textContent = noteStatus[key] || ''
  }

  // Saves one note if it changed. One save per note at a time; typing during a save
  // saves again once it lands.
  function saveNote(habitId, date) {
    var key = habitId + ':' + date
    clearTimeout(noteTimers[key])
    delete noteTimers[key]
    if (!(key in drafts)) return
    if (noteSaving[key]) { noteAgain[key] = true; return }
    var habit = habitById(habitId)
    var text = drafts[key]
    if (!habit) { delete drafts[key]; return }
    if (text.trim() === (habit.youNotes[date] || '')) {
      delete drafts[key]
      noteStatus[key] = ''
      paintStatus(key)
      return
    }
    noteSaving[key] = true
    noteStatus[key] = 'Saving…'
    paintStatus(key)
    api('/note', { habitId: habitId, date: date, note: text }).then(function (next) {
      state = next
      if (drafts[key] === text) delete drafts[key]
      noteStatus[key] = 'Saved'
    }, function (e) {
      noteStatus[key] = 'Not saved'
      toast(e.message)
    }).then(function () {
      delete noteSaving[key]
      if (noteAgain[key]) { delete noteAgain[key]; saveNote(habitId, date); return }
      // Redrawing would close the keyboard of someone still typing.
      if (typing()) paintStatus(key)
      else render()
    })
  }

  function flushNotes() {
    Object.keys(drafts).forEach(function (key) {
      var at = key.lastIndexOf(':')
      saveNote(key.slice(0, at), key.slice(at + 1))
    })
  }

  function typing() {
    var a = document.activeElement
    return !!(a && a.classList && a.classList.contains('note-input'))
  }

  function notesBlock(habit) {
    var date = selected
    var key = habit.id + ':' + date
    var box = el('div', 'notes')
    var head = el('div', 'note-head')
    var label = el('label', 'who', 'Your note')
    var id = 'note-' + habit.id + '-' + date
    label.htmlFor = id
    head.appendChild(label)
    var status = el('span', 'note-status', noteStatus[key] || '')
    status.setAttribute('data-note-status', key)
    head.appendChild(status)
    box.appendChild(head)
    var input = el('textarea', 'note-input')
    input.id = id
    input.rows = 2
    input.maxLength = NOTE_MAX
    input.placeholder = 'How did it go?'
    input.value = key in drafts ? drafts[key] : (habit.youNotes[date] || '')
    input.setAttribute('data-note-key', key)
    input.addEventListener('input', function () {
      drafts[key] = input.value
      if (noteStatus[key]) { noteStatus[key] = ''; paintStatus(key) }
      clearTimeout(noteTimers[key])
      noteTimers[key] = setTimeout(function () { saveNote(habit.id, date) }, 1200)
    })
    input.addEventListener('blur', function () {
      saveNote(habit.id, date)
      // A save that landed while typing left the squares as they were: redraw once
      // focus has settled (not during blur, which would remove where it is going).
      setTimeout(function () { if (!typing() && !noteSaving[key]) render() }, 0)
    })
    box.appendChild(input)

    var theirs = habit.ownerNotes[date]
    var them = el('div', 'their-note')
    them.appendChild(el('span', 'who', state.owner + '’s note'))
    them.appendChild(theirs ? el('p', 'note-text', theirs) : el('p', 'hint', 'No note ' + (date === state.today ? 'yet' : 'for ' + dayPhrase(date, state.today, habit.when)) + '.'))
    box.appendChild(them)
    return box
  }

  function labels() {
    var row = el('div', 'strip labels')
    row.setAttribute('aria-hidden', 'true')
    for (var i = STRIP - 1; i >= 0; i--) row.appendChild(el('span', 'dow', DOW[weekday(addDays(state.today, -i))]))
    return row
  }

  function habitCard(habit) {
    var today = state.today
    var card = el('section', 'card')
    card.style.setProperty('--c', habit.color)
    var head = el('div', 'card-head')
    head.appendChild(el('h2', null, habit.name))
    head.appendChild(el('span', 'chip', cadenceWords(habit)))
    card.appendChild(head)

    var day = selected
    var count = habit.you[day] || 0
    var done = doneOn(habit, habit.you, day)
    var big = el('button', 'big' + (done ? ' done' : ''))
    big.type = 'button'
    var when = dayPhrase(day, today, habit.when)
    var multi = habit.cadence === 'daily' && habit.target > 1
    big.appendChild(el('span', 'big-mark', done ? '✓' : multi ? count + '/' + habit.target : ''))
    big.appendChild(el('span', 'big-text', done ? 'Done ' + when : multi && count ? 'Add one for ' + when : 'Mark ' + when + ' done'))
    big.setAttribute('aria-pressed', done ? 'true' : 'false')
    if (busy[habit.id + ':' + day]) big.disabled = true
    big.addEventListener('click', function () { log(habit, day, nextCount(habit, count)) })
    card.appendChild(big)
    if (done) card.appendChild(el('p', 'hint', 'Tap again to undo.'))

    var people = el('div', 'people')
    var you = el('div', 'person')
    var youHead = el('div', 'person-head')
    youHead.appendChild(el('span', 'who', 'You'))
    youHead.appendChild(el('span', 'stat', stats(habit, habit.you, today)))
    you.appendChild(youHead)
    you.appendChild(strip(habit, habit.you, habit.youNotes, 'You'))
    people.appendChild(you)

    var owner = el('div', 'person')
    var ownerHead = el('div', 'person-head')
    ownerHead.appendChild(el('span', 'who', state.owner))
    var ownerToday = doneOn(habit, habit.owner, today)
    ownerHead.appendChild(el('span', 'stat', (ownerToday ? 'Done ' + dayName(today, today, habit.when).toLowerCase() + ' · ' : '') + stats(habit, habit.owner, today)))
    owner.appendChild(ownerHead)
    owner.appendChild(strip(habit, habit.owner, habit.ownerNotes, state.owner))
    people.appendChild(owner)
    people.appendChild(labels())
    card.appendChild(people)
    card.appendChild(notesBlock(habit))
    return card
  }

  // ---- notifications ---------------------------------------------------------

  var pushState = { status: 'checking', sub: null }
  var isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true
  var canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

  function keyBytes(b64) {
    var pad = '='.repeat((4 - (b64.length % 4)) % 4)
    var raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
    var out = new Uint8Array(raw.length)
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
    return out
  }

  function registration() {
    return navigator.serviceWorker.register('/share/sw.js', { scope: '/share/' }).then(function () {
      return navigator.serviceWorker.ready
    })
  }

  // On every open: a subscription the browser still holds is sent again, which is
  // also how one the push service rotated finds its way back.
  function checkPush() {
    if (!canPush || !state.vapidPublicKey) { pushState.status = 'unavailable'; return Promise.resolve() }
    if (Notification.permission === 'denied') { pushState.status = 'denied'; return Promise.resolve() }
    return navigator.serviceWorker.getRegistration('/share/').then(function (reg) {
      return reg ? reg.pushManager.getSubscription() : null
    }).then(function (sub) {
      pushState.sub = sub
      pushState.status = sub && Notification.permission === 'granted' ? 'on' : 'off'
      if (sub && Notification.permission === 'granted') return api('/push', { subscription: sub.toJSON() }).catch(function () {})
    }).catch(function () { pushState.status = 'off' })
  }

  function turnOn() {
    pushState.status = 'working'
    render()
    Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') { pushState.status = perm === 'denied' ? 'denied' : 'off'; return }
      return registration().then(function (reg) {
        return reg.pushManager.getSubscription().then(function (sub) {
          return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(state.vapidPublicKey) })
        })
      }).then(function (sub) {
        pushState.sub = sub
        return api('/push', { subscription: sub.toJSON() })
      }).then(function () {
        pushState.status = 'on'
        toast('Notifications on.')
      })
    }).catch(function (e) {
      pushState.status = 'off'
      toast(e && e.message ? e.message : 'Could not turn notifications on.')
    }).then(render)
  }

  function turnOff() {
    var sub = pushState.sub
    pushState.status = 'working'
    render()
    var endpoint = sub ? sub.endpoint : ''
    ;(sub ? sub.unsubscribe() : Promise.resolve()).catch(function () {}).then(function () {
      return api('/push/off', { endpoint: endpoint })
    }).then(function () {
      pushState.sub = null
      pushState.status = 'off'
    }, function (e) { toast(e.message); pushState.status = 'on' }).then(render)
  }

  function pushCard() {
    var card = el('section', 'card notify')
    card.appendChild(el('h2', null, 'Notifications'))
    var line = el('p', 'muted')
    var s = pushState.status
    if (!canPush && isIOS && !standalone) {
      line.textContent = 'On iPhone: tap the Share button, choose Add to Home Screen, then open it from your Home Screen to turn on notifications.'
      card.appendChild(line)
      return card
    }
    if (s === 'unavailable') line.textContent = canPush ? 'Notifications are not set up on this server yet.' : 'This browser cannot show notifications.'
    else if (s === 'denied') line.textContent = 'Notifications are blocked for this page. Allow them in your browser or phone settings, then reload.'
    else if (s === 'on') line.textContent = 'This device gets a ping when ' + state.owner + ' finishes.'
    else line.textContent = 'Get a ping when ' + state.owner + ' finishes, so nobody has to text.'
    card.appendChild(line)
    if (s === 'off' || s === 'on' || s === 'working') {
      var btn = el('button', 'pill' + (s === 'on' ? ' quiet' : ''), s === 'on' ? 'Turn off' : s === 'working' ? 'One moment…' : 'Turn on notifications')
      btn.type = 'button'
      btn.disabled = s === 'working'
      btn.addEventListener('click', s === 'on' ? turnOff : turnOn)
      card.appendChild(btn)
    }
    if (isIOS && !standalone && canPush) card.appendChild(el('p', 'hint', 'Tip: Add to Home Screen from the Share button to open this like an app.'))
    return card
  }

  // ---- render --------------------------------------------------------------

  function render() {
    if (!state) return
    selected = clampDay(selected || startDay(state.habits, state.today, new Date().getHours()), state.editFrom, state.today)
    // A redraw while a note has focus (a tap on a square, fresh marks) keeps the caret.
    var active = document.activeElement as HTMLTextAreaElement | null
    var focusKey = active && active.getAttribute ? active.getAttribute('data-note-key') : null
    var caret = focusKey ? [active.selectionStart, active.selectionEnd] : null
    root.textContent = ''
    var head = el('header', 'top')
    var title = state.habits.length === 1 ? state.habits[0].name : state.owner + ' & ' + state.you
    head.appendChild(el('h1', null, title))
    head.appendChild(el('p', 'muted', state.habits.length
      ? 'Hi ' + state.you + '. Tick your day and leave a note: ' + state.owner + ' sees both, and you see ' + state.owner + '’s.'
      : 'Nothing is shared with you right now.'))
    root.appendChild(head)
    if (state.habits.length) root.appendChild(dayBar())
    state.habits.forEach(function (h) { root.appendChild(habitCard(h)) })
    if (state.habits.length) root.appendChild(pushCard())
    if (focusKey) {
      var again = root.querySelector<HTMLTextAreaElement>('[data-note-key="' + focusKey + '"]')
      if (again) {
        again.focus()
        try { again.setSelectionRange(caret[0], caret[1]) } catch (e) {}
      }
    }
  }

  function load() {
    return api('/state').then(function (s) { state = s; render() }, function (e) {
      if (!state) {
        root.textContent = ''
        root.appendChild(el('p', 'loading', e.message === 'not found' ? 'This link does not work any more.' : e.message))
      } else toast(e.message)
    })
  }

  load().then(function () { if (state) return checkPush().then(render) })
  // Leaving the page saves what was typed; coming back (a Home Screen app is rarely
  // reloaded) brings fresh marks, unless a note is being typed.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushNotes()
    else if (state && !typing()) load()
  })
  window.addEventListener('pagehide', flushNotes)
})()
