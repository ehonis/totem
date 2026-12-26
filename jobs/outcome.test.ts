// Run with: node --test jobs/outcome.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { saysItFailed } from './outcome.ts'

const FAILED = [
  'FAILED RUN: the report page returned an error.',
  '**FAILED RUN** - I kept my notes from Monday.',
  '⚠️ Run failed: the site asked for a sign-in.',
  'This run failed because the page never loaded.',
  'The run didn’t finish. I will try again tomorrow.',
  'I couldn’t open the trail report today, the site was down.',
  'I still can’t sign in to the shop.',
  'I’m unable to open the site.',
  'I’m sorry, but I couldn’t open the page.',
  'I couldn’t get the forecast today; the site timed out.',
  'I couldn’t retrieve the calendar, so there is no brief today.',
  'The site is down, so I could not check prices.',
  'Couldn’t reach the site after three tries.',
  'Unable to reach the listing page.',
  'Trail report: could not load the page.',
  '## Trail report\n\nI was unable to read the page.',
  '## Run failed\n\nThe page asked for a sign-in.',
  '- I couldn’t load the page',
  'Error: the mail tool returned 401.',
  'Status: failed',
  '**Status:** failed. The page never loaded.',
  'Blocked: the page needs a sign-in.',
]
const FINE = [
  '', null, undefined,
  'Nothing new. All three holds are still in the queue.',
  'I couldn’t find any new listings, so nothing to report.',
  'I couldn’t get any new listings today.',
  'No failures today, every check passed.',
  'The build failed on main: two tests time out.',
  'Run failed on main at 9:14, and the fix is already merged.',
  'The page is back. Yesterday I couldn’t open it.',
  'Yesterday I couldn’t open the page, and today it loads.',
  'If I can’t open the page again I’ll tell you.',
  'Two beds are ready. I couldn’t check the forecast.',
  'Unblocked: the parcel left customs.',
  // About someone or something else, not the run.
  'Acme: could not send the invoice',
  'Acme: failed to open above 300 today.',
  'Dana couldn’t send the invoice, so she needs a reply today.',
  'Mets: could not complete the comeback, lost 4-3.',
  'Weather: can’t run outside today, storms until 6pm.',
  'Could not start: the 7pm race was called off.',
  'You can’t check in until 3pm.',
  'Blocked: 14 spam senders this week.',
  'Error: none',
  'Status: failed payments are down to two.',
  // It did its job, all but a detail.
  'All three sites are up; I couldn’t load one image but the report is complete.',
  'I couldn’t open the map, but all three trails are dry.',
  // One line of a list or a table is not what the run says of itself.
  '- I couldn’t load the pollen count\n- Two flights on time',
  '## Morning brief\n\n- Two flights on time\n- I couldn’t load the pollen count',
  '| Trail | State |\n|---|---|\n| Upper | Dry |\n\nI couldn’t load the lower loop',
]

test('a reply that opens by saying the run failed is one', () => {
  for (const text of FAILED) assert.equal(saysItFailed(text), true, text)
})
test('news, a quiet run and a small miss are not', () => {
  for (const text of FINE) assert.equal(saysItFailed(text), false, String(text))
})
