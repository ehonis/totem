# Money

Money reads accounts through Plaid. The bridge holds the keys and handles Hosted Link, the dashboard and phone read the same local records, and agents can suggest an action in Inbox. Accept records the owner's decision. The owner makes any payment, transfer, trade or other change independently at the institution.

## Connect

1. Create a [Plaid account](https://dashboard.plaid.com/) and apply for the [free Trial](https://dashboard.plaid.com/trial-plan) on a new US or Canadian team. Verify eligibility and check usage in the Plaid dashboard. Complete Plaid's Link setup and any required OAuth steps. Check the [institution directory](https://plaid.com/docs/institutions/) for the specific login and product.
2. In Totem, open **Settings → Connections → Accounts → Money**. Choose **Production** for live accounts on the Trial, enter the client ID and matching secret from [Keys](https://dashboard.plaid.com/developers/keys) and save. Use Sandbox on a separate test installation. Once linked, the client ID and environment are bound to that installation. Update Plaid keys accepts a rotated secret for the same client.
3. Choose Bank for checking and savings, Credit card for purchases and statements, Investment or HSA for brokerage, retirement or health savings, or Loan for a separate lender. Start the link, continue to Plaid, sign in there and select the accounts. Return to Totem after each login. Select all relevant accounts together under a login. Link separate logins individually. Check balances and product coverage under **Money**. On iPhone open it from Overview.
4. Use **Relink** on the existing institution to renew consent, repair sign-in or update selections. The first successful read after relinking replaces the selection and backfills its history. Avoid adding the same accounts again. A second connection can count them twice.
5. For a closed login or a duplicate, choose **Archive**. This pauses reads and excludes the login from reports. Totem keeps the local records, prior snapshots and Trial count. **Restore** resumes sync with the same link. Manage provider consent separately at the institution or Plaid.

[Plaid's billing guide](https://plaid.com/docs/account/billing/) lists Transactions, Balance, Investments and Liabilities on Trial. Six logins creating six Items cost $0/month under that plan. The limit is ten **lifetime** Production Items across the team. Removal never restores a slot. The count in Totem covers Items created here, and a link in progress reserves space locally. Plaid's dashboard has the team-wide count. Paid rates depend on the application and active subscriptions can begin billing on upgrade. Totem cannot check your billing plan. It uses cached balances from the accounts endpoint and skips separately priced refresh endpoints.

## Reading the dashboard

The first link requests 730 days for Transactions and all available investment history. Each provider and employer plan determines which accounts, dates, securities, cost bases and loan terms it returns. A successful sign-in may precede the rest of the history. The scheduler checks again after ten minutes, then every six hours, and checks pending Hosted Link sessions if the tab closes. **Sync** requests another read. Bank changes, pending replacements and removals use the saved cursor. Investments and liabilities are read again in full.

Money on web and iPhone shows the age of the oldest balance under net worth and each balance’s age in Accounts. Through 24 hours, a delayed reading shows **Estimate** without an amber warning. After 24 hours, the estimate and affected figures say **Stale** and show the date. A missing account, a balance with no usable prior reading, or a connection error still needs attention immediately. Use Relink for sign-in errors. If the login works, keep it linked. Totem will retry automatically.

The bridge keeps the previous balance and date on a failed sync. A failed upstream update, a local poll over seven hours old, a missing account or balance, or a reading over 24 hours old still flags the data as stale for agents and daily history. A successful poll does not reset the age of a dated provider reading. `institutions[].balanceAsOf` gives the oldest known balance time for a complete selection. `institutions[].lastSync` is the last successful poll. Each complete sync updates one snapshot for the local day in the bridge's configured time zone. The trend starts with the first two complete days.

- **Net worth** adds current USD cash and investment balances and subtracts amounts owed. Holdings are already included. A stale estimate requires a dated USD balance for every selected account, a supported account type and a completed read for each active login with its current selection. Missing accounts, unpriced balances without a previous reading and unsupported currencies leave net worth unavailable. In that case partial subtotals include only fresh balances. A login whose last sync failed on an older version may need one successful sync to confirm the account selection. Only complete, fresh totals enter the daily trend.
- **Cash flow** uses posted USD transactions. Inflows include refunds. Transfers, card repayments identified by the provider and investment activity are excluded. Switch between paired bars and lines. Choose a day, week (Monday through Sunday), month or calendar year in the picker, or select it on the chart to see its totals, spending breakdown and transactions. The arrows step one period at a time, including across chart boundaries. The current period includes activity to date. Yearly labels the current year YTD and uses the available transaction history for each calendar year. Selecting a past year and switching to Monthly opens December.
- **Upcoming** shows reported payment dates plus estimated renewals and paydays. Three recent matching, posted charges or income deposits on one account establish a weekly, biweekly, monthly or annual estimate. A price change compares the two latest charges. Recurring spend can include bills and estimates can miss irregular events.
- **Credit** uses USD card balances and limits. The dashboard includes delayed card balances through 24 hours only for confirmed account selections and labels overall utilization as an estimate if it includes a delayed card. The liabilities tool reports confirmed utilization only. Enter a score manually from 300 to 850. A new entry on the same day replaces that day's score.
- **Investments** groups securities by provider type. Mixed or uncertain funds appear as other. YTD sums transactions identified as contributions across accounts of the same plan type. Some plans combine a deposit with a purchase, omit payroll activity or include employer contributions. Compare with plan records. Base limits in `finance/summary.ts` assume self-only HSA coverage and exclude catch-up allowances. [Retirement limits](https://www.irs.gov/newsroom/401k-limit-increases-to-25500-for-2027-ira-limit-remains-7500) · [HSA limits](https://www.irs.gov/pub/irs-drop/rp-26-24.pdf)
- **Long lists**: Upcoming and Subscriptions show six rows and **Show all** when there are more than eight. A payment that is due and a charge whose price changed are never folded away (`folded` in `cashflow.ts`).
- **Hide balances** conceals amounts and Advisor details on Money, and Spending in [Analytics](analytics.md), for screen sharing. The setting is local to that device. Inbox and agent conversations have their own views.

## Net worth history

A day on which every balance was fresh is saved in `finance.json` under `snapshots`, which the trend and the `networth` command show. On any other day the stale estimate described above, when there is one, is saved apart under `estimates` with the time of its oldest balance, so one stale account no longer leaves the day blank for good. A confirmed total replaces that day's estimate and is never replaced by one. Money and the agent commands show confirmed days only. `netWorthHistory()` in `finance/service.ts` gives both, each day once and marked `estimate: true` or `false`, for [Analytics](analytics.md). A day is about 100 bytes, so the file grows by under 50 KB a year.

## Agent reads

Run `node finance/cli.ts <command>` on the bridge host with the existing bridge secret. The CLI reads JSON from the authenticated local API at `/api/finance/<command>`. The built-in gateway exposes the same reads as `finance__get_<command>`, backed by `totem_finance_get_<command>` on MCP. MCP adds `fetchedAt`. Look at `institutions[].lastSync` and `stale` for freshness and `incomplete` for partial totals. Dates use YYYY-MM-DD. Amounts are in currency units. For transactions a positive amount means money out and a negative amount means money in.

| Command | JSON fields and filters |
| --- | --- |
| `status` | `configured`, `environment`, `itemsUsed`, `institutions` with local IDs, names, `lastSync`, `balanceAsOf`, `stale` and errors |
| `accounts`, `balances` | `accounts` with ID, institutionId, name, type, subtype, mask, currency, current, available, limit, lastSync and stale, plus `totals` |
| `transactions` | `transactions` newest first, last 30 days by default. Optional `--days N`, `--account ID`, `--category food`, or inclusive `--from` and `--to` dates |
| `cashflow` | All history by default. Same filters plus `--group month\|category\|merchant`. Each `cashflow` row has name, income, spending and net |
| `holdings` | `accounts`, `holdings` with security, allocation, quantity, value and costBasis, and `contributions` |
| `liabilities` | `accounts`, `liabilities` with apr, due, minimum and statement, `utilization` and `scores` |
| `networth` | `totals` with netWorth, cash, debt, invested and incomplete, plus daily `snapshots`. Default `--days 365` |
| `upcoming` | `upcoming` rows with kind, date, accountId and amount. Default `--days 30` |
| `subscriptions` | `subscriptions` with merchant, accountId, cadence, next, amount and previous |
| `sync` | CLI only. POST requests a provider read and returns `ok` and `institutions`. Inspect errors when ok is false |

For `networth`, `accounts` and `balances`, `totals.netWorth` stays null and `incomplete` stays true when stale. The top-level subtotals in `totals` use fresh accounts only. When available, `totals.estimate` has `netWorth`, `cash`, `debt`, `invested` and `oldestStaleAt` (ISO time of the oldest stale balance). Report that value as a stale estimate with its date. It disappears on recovery.

MCP filters use the same names without dashes. For last month's food spending call `finance__get_cashflow` with the month's first and last dates as `from` and `to`, `category` set to `food` and `group` set to `category`.

The sole proposal tool is `finance__propose_action` with `title`, `reasoning` and optional `amount`, `fromAccount`, `toAccount` (masked labels) and `link` (a public HTTPS page). It returns the open inbox ID, kind and status. The owner can accept or dismiss in Advisor or Inbox. Held repeats appear in Inbox. The bridge records the decision locally. There is no execution step.

## Private storage and tests

The bridge writes mode 0600 files under `data/`. Back up `finance-tokens.json` (keys, access tokens and pending links), `finance.json` (normalized data, sync checkpoints, scores, snapshots and estimates) and `finance-proposals/` together. Only a generic title and reference go in the notes inbox. Keep these files out of version control. Bank credentials stay in Hosted Link. Account IDs are local, masks are at most four digits and raw provider responses are discarded. Setup, Link and score edits require an owner session or approval code. The ordinary bridge bearer can read the financial data and request a sync.

Run `node --test finance/*.test.ts auth/approval-bridge.test.ts` for offline Sandbox response fixtures and the real bridge approval and gateway checks. For an interactive provider test, select Sandbox in a separate test installation, use its Sandbox keys and [Plaid test users](https://plaid.com/docs/sandbox/test-credentials/), and check each product, relink and stale handling. Keep live credentials out of development checkouts.
