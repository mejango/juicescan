# Port jbm #309-#312: link-icon Share, activity share links, About audit prompt (2026-12-13)

Resources: `/Users/jango/Documents/jb/v6/evm/AGENTS.md`, `/Users/jango/Documents/jb/v6/evm/workflow/ponytail/SKILL.md`, `/Users/jango/Documents/jb/v6/evm/docs/PLAN_REFINEMENT.md`; local `tasks/lessons.md`. Worktree `.worktrees/share-activity-port` on `feat/share-activity-port` from origin/main bcbfb83.

## Plan refinement

- **Objective:** Juicescan matches juicebox.money's approved Share look and activity sharing: the header keeps only a link-icon Share; Copy audit prompt sits at the About title's right like "See all", and About always shows ("Nothing written yet" when empty); each project feed row has a link icon opening a "Share activity" sheet; `?activity=<chainId>:<txHash>` opens that row over the project page; the signal chip reads "signaled support" with "By <actor>"; feed item art is rounded; the note picture button uses Heroicons' outline photo; the shop item Share is the link icon.
- **System fit:** Link formats live in `src/juicescan-share.js` (beside `?item=`); the sheet is the existing `openShareSheet`; rows reuse `projectFeedRowsFromEvents`, `mergeSameTxActivityRows`, `renderActivityRow`. Crawler cards and the Center `/inspect` redirect live in jbcenter: it must forward `activity` before shared links open the row (reported, not in this repo).
- **Reuse and simplicity:** One `linkIcon()` in `share-sheet.js`; `projectCopyAction` gains a class and icon option instead of a second copy button. No SDK.
- **Verification:** unit tests for the link parse/format and the share text; updated e2e specs for header, About and shop share; `npm run check`.
- **Resource budget:** One branch, one PR; raise the bundle budget only with measured numbers.

- [x] Link icon, header Share, About audit prompt + empty About
- [x] Shop item Share icon
- [x] Signal chip wording, rounded item art, photo icon
- [x] Activity share sheet and `?activity=` landing
- [x] Tests and `npm run check`

Review: Node 26.13.1 with deploy-all deployments at 8ff50c2: source, deployment, generated and transaction checks, vitest 289 files / 3180 tests, coverage, bundle budget, Playwright 173 passed. `schema:check` timed out locally (both Bendystraw hosts drop the introspection request from this machine); the by-tx query's `txHash` filter was checked live. Startup budget 744,000 -> 746,500 B gzip (745,724 measured). Center's `/inspect/:chain/:project` must forward `activity` (redirect to `?activity=...#slug:id` and pass it to the jbm card) before shared row links open the row; until then they land on the project page.

# One dropdown caret (2026-11-16)

Resources: `/Users/jango/Documents/jb/v6/evm/AGENTS.md`, `/Users/jango/Documents/jb/v6/evm/workflow/ponytail/SKILL.md`, `/Users/jango/Documents/jb/v6/evm/docs/PLAN_REFINEMENT.md`; local `tasks/lessons.md`. Worktree `.worktrees/rv-juicescan-adopt` on `fix/select-caret`.

## Plan refinement

- **Objective:** No dropdown shows the browser's default arrow flush against the right edge; every one draws the same caret, inset, with padding its text cannot enter. Native selects stay native.
- **System fit:** `src/style.css` owns the look through one `select:not([multiple], [size])` rule; the selects are built in `src/*.js` with about twenty class combinations and need no markup change. Three script widths that restate the caret room (`src/discover.js` net select, `sizeSelectToText`, `src/pay-component.js`) follow the rule. No read, transaction or signing path is touched.
- **Reuse and simplicity:** The existing 10 by 6 chevron (already used by `select.create-input`) becomes the single caret; eight per-class copies (three other shapes, two gradient carets, a pseudo-element caret) are deleted. The rule is `!important` so a later `background` or `padding` shorthand cannot wipe the caret or shrink its room; boxless text-style dropdowns set `--select-caret-inset: 0px`, the only knob.
- **Evidence and unknowns:** The page CSP allows `img-src data:`. At origin/main the bare selects, `.font-selector-sel`, `.rf-chainselect`, `.style-editor-select`, `.ops-chain-select`, `.time-zone-select`, `.safe-nonce-input`, `.funding-chart-select` and `.operator-edit-jwt` selects show the native arrow, and `.create-amount-cur` lets text run under its caret. Live project pages could not be rendered here (the indexer answers 429 to a keyless local build), so their dropdown classes were rendered with the shipped stylesheet in a gallery instead.
- **Verification:** `test/e2e/select-caret.spec.js` reads the computed style of a bare select and of every class the app uses, enabled and disabled, in the built bundle at four widths; it fails on the old stylesheet. Screenshots at 1280 and 390 of Discover, Create, Actions and the gallery. Then `npm run check`.
- **Resource budget:** One stylesheet rule, deletions, three script constants, one spec. Startup shrinks (740,889 B gzip against the 742,100 ceiling). Replan if a rendered dropdown shows two carets or clipped selected text.

- [x] Global rule, per-class carets removed
- [x] Script widths follow the caret room
- [x] Spec, shown to fail on the old stylesheet
- [x] Rendered at 1280 and 390
- [x] `npm run check`

Review: `npm run check` exits 0 on Node 26.13.1 with `DEPLOY_ALL_DEPLOYMENTS_DIR` at the pinned deploy-all-v6 commit (272 unit files, 2824 tests; 152 browser tests). Startup 740,889 B gzip, ceiling unchanged. Not rendered: live project pages (indexer 429 for a keyless local build); Safari and Firefox.

# Fewer network requests (2026-11-16)

jango's rule: a page loads what it needs once, then refreshes about every 30 seconds or on a distinct user action; faster polling only for a short window right after the user sends a transaction. Bendystraw allows 100 requests per minute per IP. No read that protects money or correctness is removed or weakened. Branch `perf/lean-network`, not pushed, for review.

- [x] 1 Activity card: 30 s poll; a tick sends one probe and reloads (activity, ruleset rows, pending payments) only when it changed; sucker map kept per project for the session; post-transaction fast path unchanged. `test/activity-poll.test.js`.
- [x] 2 Live price: no timer without a pool; pool key and slot0 read once per refresh; indexed history paged again only when the indexer's row counts changed (full paging kept, no incremental merge). `test/price-refresh.test.js`.
- [x] 3 Indexer failures: a 429 without Retry-After waits 5 s and is retried once (`test/bendystraw-batching.test.js`); a failed poll tick doubles the interval, capped at 4 minutes, reset on success (`test/live-poll.test.js`).
- [x] 4 Safe queue: in-flight dedupe for `listPendingSafeTxs`; nothing kept after it settles, so dialog-open and propose-time reads stay fresh. `test/safe-runtime.test.js`.
- [x] 5 Bridge leaves over an hour old persisted with `src/cache.js` (`src/bridge-leaves.js`), validated by the outbox count, still verified against the emitted root, dropped on a mismatch. `test/bridge-leaves.test.js`.
- [x] 6 Empty bridge table: retry only when a read threw. `test/bridge-movements-listener.test.js`.
- [x] 7 Held writes: 30 s, skipped while hidden, focus refresh at most once per 30 s, an unsettled row re-read for ten minutes and then only by Check, which reads again before offering a release. `test/held-writes-polling.test.js`.
- [x] 8 `waitForSafeExecution`: 4 s for the first minute, then 30 s. `test/safe-app.test.js`.
- [x] 9 Safe queue page: a host is repeated only after a 5xx or a network error; the legacy host is still tried. `test/safe-runtime.test.js`.
- [x] 10 Real: the price timer and, on phones, the activity loop stopped for good once their tab was switched away. Both use `src/live-poll.js` and resume on `jb:tab-shown`, which `showTab` dispatches.
- [x] Full `npx vitest run`, `npm run check:source`, `schema:check`, `transaction:check`, `check:bundle`; commits per finding.

## Review
- Startup grew 1,094 B gzip (740,086 to 741,180), over the 741,000 ceiling; the ceiling is now 742,100 in its own commit, for jango to accept or reject.
- Not covered by a unit test: the one line in `showTab` that dispatches `jb:tab-shown` (the resume itself is tested in `test/live-poll.test.js`).
- Seen, not changed, not verified in a browser: the price refresh appears to draw pool values without the base-currency conversion the first load applies when the issuance currency differs from the accounting token.

## Plan refinement
- **Objective:** Juicescan asks the indexer, the Safe service and RPC less often or not twice, per the ten audited findings, with no change to what a user is shown before signing. Success is each finding done with a test that fails without it, or skipped with a stated reason.
- **System fit:** Read cadence lives with each card in `src/discover.js`; the indexer client (`src/bendystraw-client.js`), Safe service client (`src/safe.js`), held writes (`src/held-writes.js`) and cache (`src/cache.js`) keep their owners. Pre-sign re-reads, Safe policy and nonce re-verification, proof reads and the fee-buyback block watch are untouched; authority and execution links are unaffected.
- **Reuse and simplicity:** One new small owner, `src/live-poll.js`, holds the poll rule (30 s, idle while hidden or detached, resume when shown, double after a failure) for both the activity card and the price chart instead of two hand-rolled timers. Reused: `cacheGet`/`cacheSet`, the nonce in-flight pattern, `onDocumentWhileConnected`, `ammPriceFromSqrtPriceX96`, `readPoolState`.
- **Evidence and unknowns:** The findings come from a read-only audit at 9936c82 and each is re-read in source before a change. Unknown until tried: whether an incremental swap merge is safe (the series is downsampled and reserves are replayed, so a count probe with full paging on change is the fallback), and whether the live indexer accepts the aliased probe query (the schema check covers the fields).
- **Verification:** A vitest regression per behavior change (fake timers for cadence), the affected tests as each lands, then `npx vitest run` and `npm run check:source`. The deployment-parity step of `npm run check` fails locally for environment reasons and is not part of this evidence.
- **Resource budget:** One worktree, one finding at a time, `discover.js` read by line range only, small commits. Replan if a finding is wrong in source or a change would delay or weaken a pre-sign read; such a finding is skipped and reported.

# Parity with juicebox.money (2026-11-13)

jango: fix everywhere Juicescan is behind and everywhere juicebox.money is behind; home page and sign-in stay different by design; the Build guide becomes the same; revnet.money aligned too, scoped to revnets; thorough; unsure items go in one list at the end. Source reports: scratchpad `parity-1..5-*.md` (Juicescan 53b7882 vs juicebox.money 0512c604).

Juicescan PRs, in order. Each is re-checked against the cited lines before a change, lands with a regression test, and passes `npm run check`.

- [x] J1 Safety: Set terminals prefilled from the live list; transfer acknowledgement; pay amount cleared when a chain switch changes the token; payment notice in the pay review; paused payments read and blocked; Safe proposal is its own state in every flow (cash out, loan, repay, redeem, move, bridge claim, owner actions, batch, launch); cash out minimum row on the pool route; queued movements keyed by pair, token and sucker; single-chain distributions verify the receipt. Done in PR #106.
- [x] J2 Same result: ERC-20 deploy salt is juicebox.money's `keccak256("jb-erc20:name:symbol")` in both deploy paths; chain order Ethereum, Base, Arbitrum, Optimism; cash out tax as its 0 to 1 value; a revnet starts at 0.1; launch salt random per launch; each client names the other's `.jb` draft on import; a failed route read fails the token list with a retry; a tier with unread flags is not buyable with credits. Held for jango: router ERC-20 authorization (Permit2 here, plain approve there), a shared `.jb` format, which salt continues tokens already deployed here.
- [x] J9 The SDK 6.6.0 rules, ported by hand (`src/project-hooks.js`, `buildPayPermit2Metadata`): the buyback hook is the one the current ruleset calls for the direction (use flags, a revnet's own registry, the omnichain deployer's extra hook, any hook generation), the pool summary included; every ERC-20 payment from a plain wallet signs a free Permit2 authorization, direct or routed, an already approved terminal asks for nothing, and any account with code approves the exact amount; `addToHookMetadata` keeps the reserved word and refuses malformed metadata; a revnet's own fee is netted in the holder's cash out value and the unit value. The floor chip stays labelled before fees.
- [ ] J3 Launch: done: an empty owner or operator uses the connected wallet; a Safe launch ends as proposed and stays off Relayr (one chain at a time, the Safe app is bound to one chain); every accepted token mapped on suckers, CCIP by default; price feeds stay addable for a custom token; revnets always deploy with the shop config; gates for ticker, unlinked pairs, unfinished items and a start under an hour out; an hour of lead behind a notice. Open: metadata through Center (Center refuses a site with no fixed origin, for jango), re-signing only unfinished chains, live price feed gate, a receipt for every chain.
- [ ] J4 Gates and review: done: holders of QUEUE_RULESETS, SET_PROJECT_URI and SET_SPLIT_GROUPS pass the owner gate; a ticked acknowledgement before every send; owner powers check each selected chain's rules; pool parameters bounded before review; pay review in plain rows (J1). Open: old and new values in ruleset, split, metadata and shop reviews; permission ids for the remaining owner powers.
- [ ] J5 Missing features: wallet balance line and dollar value on the pay card; cover image, extra links; funding chart; 404; header stats; deadline names; activity paging; pool migration and market editing; held-writes list; Simple preset; multisig owner.
- [ ] J6 Wording: every shared string reads as juicebox.money's (after its own rule breaches are fixed there).
- [x] J7 Build guide mirrors juicebox.money's (`src/build-sections.js`, the resolved `BUILD_SECTIONS`), as Learn does; the two guides link to each other inside the bundle.

- [x] J9 Pinata key fields and gates removed (Center pins with no setup). A first token deploy says that later chains need the same account, name and symbol (`TOKEN_SAME_ADDRESS_NOTE`).
- [ ] J8 Round two, after jango's rulings of 2026-11-13. Done: price feeds checked live on the review step, every chain, before pinning, with Retry; a receipt line for every launched chain, and an unreadable project ID says not to resubmit; tickers without a dollar sign; testnet indexer at testnet.bendystraw.xyz; metadata pins through Juicebox Center with no key (needs Center #110 deployed), and a launch never goes out without metadata; the token editor deploys an existing token on the chains missing it, at the same address when this sender can reproduce it. Open: the Pinata key fields are now dead UI and come out; Safe launch on several chains as one proposal per chain through the owner wallet path; one `.jb` format shared with juicebox.money and revnet.money; the buyback hook and router terminal resolved through the ruleset data hook, and the revnet fee netted, inline; Relayr first with ordered sends as the fallback; re-signing only unfinished chains.
- [x] J11 A relayed owner change is simulated from the signer on each chain before any forwarder signature (`simulateRelayedCalls`); a revert is refused with its chain. Launch already estimates each leg before signing.
- [x] J10 Rulings of 2026-11-14: a Safe launch on several chains is refused with what to do instead (connect a wallet, name the Safe as owner); Set terminals sends an empty list only with Allow an empty list turned on (it stops payments and cash outs), the same field juicebox.money has.
- [x] J12 The shared `.jb` file (version 2, rulings of 2026-11-14): `src/jb-draft-format.js` is the SDK's format module with its types removed (regenerated by `build/port-jb-draft-format.mjs`, held to the SDK's vectors by `test/jb-draft-format.test.js`); `src/jb-draft.js` maps the file to and from the launch form's state and refuses what the form cannot express (a new Safe, Sticky splits, unlinked chains, a later project stage that keeps the issuance before it, item voting units, and more, each by name). Import, export and the live-project export all go through it; the browser's saved draft keeps the form's own state. The test builds every chain's launch call before and after a round trip and requires them equal. Version 1 files are refused by name.

juicebox.money and revnet.money items are tracked in those repos' `tasks/todo.md`.

## Plan refinement
- **Objective:** For the same user action on the same project, Juicescan and juicebox.money (and revnet.money for revnets) do the same thing and say the same words; the home page, sign-in and SDK use stay different. Success is each listed gap closed with a test, or put to jango in the end list.
- **System fit:** juicebox.money (through the SDK) is the reference for behavior and wording unless its side is the gap. Juicescan keeps one owner per rule: `component-base.js` `executeTransaction` owns send states, `chain.js` owns chain order, `create-flow.js` owns launch, `discover.js` cards consume them. Mirrored copy keeps its source (Learn, and now Build, from juicebox.money).
- **Reuse and simplicity:** Fix the shared owner once (for example the proposed state handled in the status setter, not per card). Port juicebox.money's rule rather than inventing a third. No SDK dependency is added to Juicescan. Features that need a hosted service juicebox.money has and a static site cannot (card or bank) go to the end list.
- **Evidence and unknowns:** The reports are subagent readings; 13 Juicescan claims were confirmed by me, the rest are re-read before each change. Unknowns that need an owner ruling (which salt wins for projects already deployed, which wording wins where Juicescan's is the clearer one, cash out tax as decimal or percent) are held for the end list unless juicebox.money's rule is plainly the reference.
- **Verification:** A unit or browser regression per fix, reverted once to see it fail where the fix is a gate; full `npm run check` per PR; CI green before asking to merge. Transaction-argument changes round-trip through the ABI tests.
- **Resource budget:** One worktree, PRs sized so one `npm run check` (about 8 minutes) covers each; edits in the main session; read-only subagents only for the revnet comparison and for review. Replan if a fix needs an SDK release or a contract read contradicts a report.


# Open first, fill in after (2026-11-14)

jango: do the whole inventory of places where Juicescan can feel faster the way juicebox.money does, without giving up data integrity; merge to main when ready. The inventory is the 2026-11-13 read-only sweep (sections A to E below).

Rule for every item: the click answers at once (dialog, pressed button, placeholder row); nothing can be agreed to or sent until the exact call and every read that decides it is on screen; a failed read is said, never replaced by a default.

- [x] Shared lever: `openPendingReview` (confirm dialog opens with known rows, "Loading…" for the rest, acknowledgement and Confirm locked), `busyWhile` for buttons, a status line while an earlier held write is checked. `test/confirm-pending.test.js`.
- [x] A. Clicks that showed nothing while reads ran: project card, Cash out button, Safe queue Sign and Execute, item discount and remove, free mint review, redeem items, LP claim fees, Burn, Launch and Pay tool forms, owner and operator forms, lazy chunk downloads.
- [x] B. Reviews that waited behind a status line: Pay, Cash out, loans, payouts and allowance, distribute reserved, bridge claim, execute and sync, Move and Add liquidity, Safe batch, queue rulesets, create launch and resume, Relayr review, Defifa actions, LP move and remove, edit splits.
- [x] C. Views that went blank: handle URL tab switches, the rebuild after a confirmed transaction, account page lists and route, Defifa panel, tool form chain discovery, Data tab and contract read.
- [x] D. Independent reads run together instead of in sequence, in every flow touched above.
- [x] E. Rows that popped in late get a placeholder from the first paint.
- [x] Each item ends changed with a test, or listed in the review with the reason it stays.

## Review (2026-11-14)

Built as one shared lever plus six sections in isolated worktrees, each diff read before merging. Two Codex passes on the combined diff.

Changed on review: the bridge fee probes stay in order (probing every budget at once always cost the slowest probe and let a throttled RPC raise the fee shown); a routed subtab now switches on a reused page (cached sections keep their switch, slugs accepted), which the handle URL reuse exposed.

Left as they were, with the reason:
- Relayr payment review: a test pins that a different runtime is rejected before the review opens; one code read of delay.
- Cash out by direct pool sale, and Add liquidity submit: both use the stepped pay dialog, whose step list depends on the authorization plan read. The buttons already disable and say what they are doing.
- Contract warnings under the header, the "Rules change in" notice and "Your loans": most projects and wallets have none, so a placeholder would appear and vanish for the majority.
- Pending multisig cards, Distribute form, pending payments per row: already open-first or already parallel.
- Cash out inventory then route, Defifa cash out's two prepares, the handle editor's record checks, token edit's token verification first: each read depends on the one before it.
- Owner and operator form buttons: the shared path now says "Checking who can send this…" at the click; the buttons themselves get no visual disable because the shared path does not hold them.
- After a confirmed transaction no card has its own refresh: the page is still rebuilt from fresh data, and the old page stays visible but inert until the new one has loaded (or 4 seconds).

Known cost: a tool form opens as soon as its chain choice is settled, so a chain that answers later re-renders the form once.

Not verified against live wallets or a live Safe. The page handoff, handle URL tab switches and the first-use loading dialog are covered by unit tests of their parts and by the existing browser suite, not by a browser test written for them.

## Plan refinement
- **Objective:** Every listed Juicescan action responds at the click and fills in as reads land, with no change to what is sent or to which reads gate a send. Success is each inventory item changed and tested, or recorded with the reason it stays as it is.
- **System fit:** `component-base.js` owns the confirm dialog and `executeTransaction`; flows in `discover.js`, the tool components, `create-flow.js`, `safe-batch-ui.js`, `relayr.js` and `project-ops-modals.js` consume it. The pending state lives in that one dialog and is handed to `executeTransaction` through the existing `confirmSession` path, so prepared call, authority, send and receipt handling are untouched. juicebox.money and revnet.money already work this way, so no port is owed there.
- **Reuse and simplicity:** One pending mode in the existing dialog and one button helper; no second dialog, no state library, no SDK. Views reuse their existing skeletons and caches. Sequential independent reads become `Promise.all` in place; dependent reads keep their order.
- **Evidence and unknowns:** The inventory came from subagent sweeps at 39f2a09 with four items spot-checked; every item is re-read at current main before it changes. Unknown: which E placeholders shift layout more than they help, and whether the post-transaction rebuild can refresh in place without stale cards; both are decided against the code, and anything that would trade integrity for speed stays and is listed.
- **Verification:** Unit regression per changed flow (pending dialog locks Confirm, failed read fails closed, busy button), the existing transaction suites unchanged and green, `npm run test:ci` including the browser suite, one independent review of the combined diff, CI green before merge.
- **Resource budget:** The shared lever first in the main session; then sections split by file region across isolated worktrees from that commit, each brief carrying these rules and resources; I review every diff before merging it into one branch and one PR. Replan if a section needs the dialog API to change or main moves under a region being edited.

## 2026-11-14: Owner gates and read parity with juicebox.money (J5a)

## Plan refinement
- **Objective:** Close the Juicescan gaps the round 8 comparison found that are plain to verify: operators holding the matching permission can use the owner powers juicebox.money lets them use, and the project header and ruleset detail show what juicebox.money shows. Success is each item changed with a test, and nothing else sent differently.
- **System fit:** `discover.js` owns the owner power list, the header and the ruleset rows; `runAuthorityActionAcrossChains` already takes a `permissionId` and checks it onchain, so each power only names its id. No SDK, by rule; the ids are the V6 `JBPermissionIds` values juicebox.money uses.
- **Reuse and simplicity:** One `permissionId` field per power on the existing list, read by the one runner. Header stats reuse the existing formatters. The not-found state is one render function for malformed routes and missing groups. Skipped: a shared permission table module, since the ids are used in one file.
- **Evidence and unknowns:** Ids checked against `JBPermissionIds.sol` and juicebox.money's authority map. The comparison report is model output; each item was re-read in both clients before changing. Unknown: whether jango wants the "This juicebox is empty" wording and the "raised" and "holders" stats as written; listed for him.
- **Verification:** A unit test per item (`owner-power-permissions`, `ruleset-deadline-name`, `project-links-and-cover`, `header-stats`, route not found), `npm run test:ci`, one Codex pass over the branch diff, CI green on the PR.
- **Resource budget:** Main session only, one branch stacked on #116, one PR. Replan if #116 changes the launch surface under these files.

- [x] Owner powers pass for an operator holding the matching permission
- [x] Ruleset detail names a known rule-change deadline by its length
- [x] Header: cover image, WhatsApp and Instagram links, raised and holders stats
- [x] A route that names no project says so
- [x] Full check, Codex pass, PR

### Review
- Owner powers (mint, set controller, set terminals, migrate, add price feed, set token, buyback hook, pool and TWAP, router terminal, add accounting token) each name the `JBPermissionIds` value that delegates them, and the one runner checks it onchain, so an operator holding it passes the gate as on juicebox.money.
- Ruleset detail names a known rule-change deadline by its length. The header shows the cover image, WhatsApp (https only) and Instagram (handle pattern) links, and raised and holders stats. A malformed route or a missing project says so instead of showing the grid.
- Verification: `npm run check` green (2576 unit tests, 148 browser tests). Codex `gpt-6.1-sol` two passes: one finding fixed (a metadata refresh dropped the Instagram link), pass 2 CLEAN.
- Total distribution budget raised 2,135,000 to 2,140,000 B gzip, measured 2,135,380.
- Not done here: the rest of the round 8 list (pay card balance and dollar line, funding chart for custom projects, activity paging and bridge rows, held-writes list, Simple preset, multisig owner, old and new values in reviews, Relayr re-sign of unfinished chains). New copy for jango: "This juicebox is empty" and its line, the "raised" and "holders" stats.

## 2026-11-14: Pay the better of the listed routes (J6)

- [x] Project pay card: a token the project takes directly is also quoted through the router the project lists; the payment goes to the route that gives the payer more.
- [x] One ranking for both pay surfaces (`payRouteIsBetter` in `pay-preview.js`): most tokens to the payer, then the larger minimum, then total issuance, then the direct terminal. The same order as the SDK's `prepareBestUserPay`.

## Plan refinement
- **Objective:** Ruling 1 of 2026-11-14: a payment is quoted on every terminal the project lists and takes the best, the same on all three clients. Success is the project card paying the router when it quotes more and the direct terminal otherwise.
- **System fit:** The card's preview already carries the prepared metadata and minimum; it now also carries the terminal it was quoted on, and the send reads the terminal from the reviewed preview. The listed-terminal check at send (`paySurfaceAllows`) still runs on the chosen terminal.
- **Reuse and simplicity:** `prepareCardPay` per route, the existing ranking moved to the module both surfaces import. Item checkout and add to balance are unchanged. No SDK.
- **Evidence and unknowns:** The card's terminal surface (`readProjectPaymentSurface`) says whether the directory lists the registry and the multi terminal; without it the card quotes the token's own entry only.
- **Verification:** Unit tests for the tie-break and for the card paying each route; `npm run check`; Codex until clean.
- **Resource budget:** One branch from main, one full gate, review passes as needed.
- **Authority and recovery:** A pull request, merged on jango's word. One commit; reverts alone.
- **Agent-system impact:** None.

## 2026-11-14: Paged activity and listed terminals in the Pay tool (J7)

- [x] Project feed loads the newest 250 rows per indexer query, then a "more" control loads the next page. The 15 second refresh reads the loaded window only, not the whole history.
- [x] Standalone Pay tool quotes only the candidates the project's directory lists. An unread directory keeps both candidates, since the preview still gates the send.
- [x] Launch defaults checked against the 2026-11-14 ruling: new revnet stages already start with no cut and a cash out tax of 0.1. No change.

## Plan refinement
- **Objective:** Close two J5 gaps against juicebox.money: its feed pages at 250 with a "more" control, and its pay route candidates come from the project's listed terminals. Success is a bounded refresh and no quote on an unlisted terminal.
- **System fit:** `fetchBendystrawCollectionPages` already takes a row cap and reports `capped`. `mergeActivityPages` stops the merged feed at the newest edge of a capped query so rows never show with gaps; ruleset rows from chain state join once the window reaches back to them.
- **Reuse and simplicity:** juicebox.money's strings ("more", "Loading…", "Could not load more activity. Try again."). No new module. No SDK.
- **Evidence and unknowns:** Bendystraw limits a caller to 100 requests a minute; an open project with a long history spent several per refresh. Rows sharing the edge's exact timestamp may wait for the next page.
- **Verification:** Unit tests for the merge and for the Pay tool's listed filter; `npm run check` (2587 unit, 148 browser, green); Codex until clean.
- **Resource budget:** One branch from main, one full gate, review passes as needed.
- **Authority and recovery:** A pull request, merged on jango's word. One commit; reverts alone.
- **Agent-system impact:** None.

## 2026-11-14: Funding chart for custom projects (J8a)

- [x] Overview of a custom project shows a Volume / Balance bar chart with a range choice, the same series juicebox.money draws. Revnets keep the price chart.

## Plan refinement
- **Objective:** Close the J5 funding chart gap. Success is a custom project's Overview showing cumulative dollar volume (payments plus direct additions) or dollar balance over a chosen window.
- **System fit:** `src/funding-chart.js` holds the series rule (`fundingChartPoints`, a hand port of juicebox.money's `bucketize`) and the card. `discover.js` only fetches the two indexed collections and mounts it.
- **Reuse and simplicity:** Native selects for metric and range, an inline SVG with a title per bar. Existing paged indexer fetch. No chart library, no SDK.
- **Evidence and unknowns:** The card stays hidden when there is no history or the read fails; the page's numbers do not depend on it. Not rendered against the live indexer in a browser.
- **Verification:** Unit tests for the series and the card; `npm run check`; Codex until clean.
- **Resource budget:** One branch on top of J7, one full gate, review passes as needed.
- **Authority and recovery:** A pull request, merged on jango's word. One commit; reverts alone.
- **Agent-system impact:** None.

## 2026-11-14: Round 9, jango's answers to the end list (J9)

- [x] J9a Funding chart Balance is holdings at today's price: each token's indexed balance history times today's price (chain ETH feed, 1 for USDC, newest indexed rate otherwise).
- [x] J9b Every launch goes through JBOmnichainDeployer, also on one chain (no sucker configurations, zero sucker salt), so the project can connect a chain later. Queueing for such a project already goes through the deployer.
- [x] J9c Payment notice differences across chains, and a failed notice read.
- [x] J9d Pay card and Pay tool say "You get about" and show the guaranteed floor when a market price sets part of the amount.
- [x] J9e Held-writes list, Simple preset, old and new values in the queue review, and the queue refuses a copied ruleset whose shop the deployer would not carry on any chain. Full check green (2612 unit, 148 browser); Codex pass 3 CLEAN.
- [x] J9f Old and new values in the splits and details reviews (`src/edit-review-rows.js`). Full check green (2617 unit, 148 browser). Codex three passes: four wording findings fixed; two set aside (a split's runtime fallbacks when the project has no token or terminal, and 0xdead shown as an address).
- [ ] J9g Builds still owed, each its own pull request: Relayr re-sign of unfinished launch chains, multisig owner creation, old-pool position move. Asked of jango with a design for each.

## Plan refinement
- **Objective:** Close the items jango answered on 2026-11-14 so Juicescan does what juicebox.money does and states only what is true.
- **System fit:** The chart series stays in `funding-chart.js`, launch routing in `create-flow.js` `buildLaunchArgs`, each a hand port of the juicebox.money rule. No SDK.
- **Reuse and simplicity:** J9a reuses the page's ETH feed read and the paged indexer reader. J9b deletes two launch branches.
- **Evidence and unknowns:** `JBOmnichainDeployer._launchProjectFor` deploys suckers only for a nonzero sucker salt, and its no-shop overload still deploys an empty 721 hook, so every such project can queue through it. Bendystraw `origin/main` values a V6 balance per token at the rate when it last moved (the J8a note about flow accrual came from a stale checkout). The indexer reads a several-field clause inside OR as any of those fields, so history is read per deployment, and the project record batch now wraps each project in its own AND. Not launched on a live chain from this branch.
- **Verification:** Unit tests per rule; the full `npm run check`; CI green before merge.
- **Resource budget:** One branch, one pull request.
- **Authority and recovery:** A pull request, merged on jango's word; a new build is published only when asked. One commit per item.
- **Agent-system impact:** None.

## 2026-11-14: Round 10, the builds still owed (J10)

- [x] J10a Relayr launch: finish unfinished chains. A paid bundle that left chains unfinished signs the SAME launch call again for those chains at the SAME forwarder nonce and funds one new bundle (`src/launch-retry.js`, `finishCreateRelayr`, `relayrPostBundle` `replaces`). jango approved keeping the launch calldata in browser storage and letting the nonce guard accept a same-nonce replacement of the same action.
- [x] J10b Multisig owner creation in create. The owner (or a revnet's operator) can be a new Safe: 2 to 20 signers and an approval count. Its address is fixed by them and the launch's salt, the same on every chain, and each chain's launch goes out as one Multicall3 batch that creates the Safe and then launches (`src/safe-create.js`, `withSafeCreation`, `checkSafeCreation`). The shared `.jb` file's `safe` is read and written instead of refused.
- [x] J10e Exact pay route choice. With a wallet connected, each native-token route is run as the payer (the amount lent to the call) and the one that delivers the most tokens wins; a reverting route is dropped while another is left; otherwise the previews decide. One rule for the Pay tool and the project pay card (`bestPayRoute`, `pickPayRoute` in `src/pay-preview.js`; `runUserPay`, `isExecutionRevert` in `src/pay-prepare.js`), the hand port of the SDK's `prepareBestUserPay` with `simulateFrom`.
- [x] J10c Old-pool position move. A position left in a pool the project's buyback has moved off shows "Move to new pool" in Your LP positions: one `modifyLiquidities` unlock burns it and mints the same band in the current pool, funded only by the burn (`prepareMoveToCurrentPool`, `openLpPoolMove` in `src/discover.js`), the hand port of juicebox.money's `liquidityMovePlan`. `test/lp-pool-move.test.js` pins the unlock to that function's output for the same inputs. Refused when the current pool is unopened, priced more than 1% from the old pool, or not the same pair, fee and spacing.
- [x] J10f Position edit. "Edit" on a position in the current pool sets what it should hold and the range it covers, in one transaction: increase, decrease, re-band (the burn funds the mint), or remove (`src/lp-edit.js`, loaded on first use). It is the hand port of juicebox.money's `buildEditLiquidityPlan`; `test/lp-edit.test.js` pins all four kinds, on a native pair and an ERC-20 pair, to that function's output (`test/fixtures/lp-edit-vectors.json`). It replaces the band-only "Move". The position and the price are read again at Review and right before sending.
- [x] J10g The two-sided market (`src/lp-market.js`, loaded on first use), a hand port of juicebox.money's `src/lib/market-liquidity.ts` pinned to its output (`test/lp-market.test.js`, fixtures from that module). The add form opens on "Make the market" when the project has a floor and a ceiling: two single-sided mints in one call. Two positions in the current pool whose bands meet get "Edit market": each side's amount on its own, and a re-fit of both to the floor and ceiling as they stand, one call. Reviews list approvals and the Safe batch through the add form's helpers; every edit is sent through `runAddLiquidityTxs` (Safe queue guard, a re-read after approvals). Review fixes carried here: a re-band is refused when the burn no longer covers the mint at the live price (also juicebox.money #194).
  - Evidence: on a local anvil fork of Base (projects 3 ETH pair, 6 USDC pair, a fresh funded key) the market mint, a market edit, a market re-fit, and a position increase, decrease, move with new capital, move with the same holdings and removal all executed, with onchain liquidity equal to each plan, pulls within the reviewed funding and returns above the floors. The first runs reverted with viem's bare gas estimate; with a gas limit they pass. Juicescan's sender pads its estimate (`contractGasWithHeadroom`).
  - Not run: the old-pool move (needs a position in a retired pool), anything through a Safe, and the dialogs themselves in a browser.
  - Left out on purpose: claiming both sides' fees in one call. Each position keeps its own Claim fees.
- [x] J10h Raised by chain on hover, and the issuance price preview in Create.
- [x] J10j Claim both sides of a market in one call (jango, 2026-11-15: "i want it"). Small and obvious: `prepareCollectLpFees` takes `pos.claimIds` and encodes one zero-liquidity decrease per position plus one TAKE_PAIR, the bytes juicebox.money's `buildCollectMarketFeesUnlockData` builds; the same review and sender as a single claim; "Claim market fees" on the selling side's row. Test in `test/open-first-bridge.test.js`.
- [x] J10k A re-band's reviewed cap is enforced onchain (jango, 2026-11-15: "yeah built it, sounds right"). A move (`lpEditPlan`) and a market re-fit (`lpMarketEdit`) end in `SETTLE` of each reviewed cap from the caller plus `TAKE_PAIR` (`lpCappedClose`) in place of `CLOSE_CURRENCY` x2: the PositionManager's `_getFullCredit` reverts when a currency is still owed, so the wallet cannot pay more than "Authorizes up to". Same bytes as juicebox.money (fixtures regenerated from its builders) and revnet.money. Fork evidence: Base projects 3 and 6, re-bands funded in ETH, USDC and project token execute with the unused part of the cap returned, market re-fits execute, and the same plans with caps cut to a tenth revert with `DeltaNotPositive` (0x4c085bf1).
- [ ] J10i Asked of jango: Sticky split recipient (Juicescan has no pinned source for Sticky's addresses), the deployment check dialog, paying by card.
- [x] J10d Other items are split into J10h (built) and J10i (asked).

## Plan refinement
- **Objective:** Juicescan can do what juicebox.money does for the remaining owner and creator actions, each as its own pull request.
- **System fit:** The relay guard stays in `relayr.js` (one new journal option, `replaces`); the launch rule in `launch-retry.js`; the create flow only wires them. No SDK.
- **Reuse and simplicity:** J10a reuses the existing bundle, payment and receipt code. The proof that a chain launched is the destination transaction itself (forwarder, signer, exact call), so no Relayr record is trusted. The nonce rule is one line: a request of the same action, signer, chain and nonce may replace the saved one.
- **Evidence and unknowns:** OpenZeppelin's `ERC2771Forwarder.execute` reverts as a whole when the inner call fails, so a used nonce means a request at it ran. Two requests at one nonce cannot both run. Not run against the live Relayr service.
- **Verification:** Unit tests for the outcome rule, the saved calls, the launch proof and the guard's replacement path (refusal restores the paid receipt; another action's reservation is never replaced); the full `npm run check`; Codex until clean.
- **Resource budget:** One pull request per item.
- **Authority and recovery:** Pull requests; jango said "merge all" for round 9 only. The paid receipt is archived under `jb-relayr-retired-v1:` before it gives way. One commit per item.
- **Agent-system impact:** None.
- J10b evidence: the predicted address equals the SDK's own test vector. Read-only checks on Ethereum, Base, Arbitrum, Optimism and their Sepolia testnets show the pinned Safe 1.4.1 code hashes hold and a simulated creation returns the predicted address, the same on all eight. On a local Base fork, a project (one chain, and one leg of two) and a revnet (same two shapes) launched through the batch with the gas a wallet estimates; the Safe verified afterwards and `JBProjects.ownerOf` is the Safe. A second run of the same batch is accepted as "already there"; another policy at that address is refused.
- J10b not done: not run through Relayr, not sent on a live chain, not rendered with a wallet. A relayed launch does not confirm the Safe after it lands (the direct path does); the check before signing covers it.
- J10b new copy for jango: "Create a multisig so its signers approve decisions together." / "Use your wallet or an existing multisig." / "Create a multisig" / "Already have an owner in mind?" / "+ Add signer" / "Approval policy" / "The multisig is created in the launch, at the same address on every chain." The first six mirror juicebox.money; the last is new.
- J10b review: Codex `gpt-6.1-sol` four passes. Fixed: the Deploy summary named the wallet as operator; a resumed direct launch skipped the Safe confirmation; a resumed review showed only the encoded batch (it now names the Safe, its signers and the launch inside). Pass 4 CLEAN. Full check green: 2650 unit tests, 148 browser tests. Total budget 2,151,000 B gzip, measured 2,149,531.
- J10e evidence: unit tests for the choice, the run and the revert reading (seven node answers through viem's own error handling). Not run against a live chain.

## 2026-11-15: Sticky split recipient and the deployment check (J11)

jango, 2026-11-15: "1. add to juicescan. 2. lets add to juicescan."

- [x] J11a Sticky recipient, shown. A split whose hook is the chain's StickyDistributor reads "Sticky holders stuck 4 to 52 weeks → SYMBOL" in the split lists, shop item routing, the activity feed, the edit review and the decoded call (`src/sticky.js`).
- [x] J11b Sticky recipient, edited. The split editor's Hook type offers Sticky (token, all holders or holders stuck N weeks, optional maximum). Before anything is signed, each chain is checked the way the distributor checks it (`PROJECT_ID()` then `StickyHook.tokenOf`), and reserved tokens need the project's ERC-20 there.
- [x] J11c Sticky recipient, launched and queued. Create and the queue form offer Sticky for payouts and reserved tokens (never shop items). A new custom project's reserved tokens are refused with juicebox.money's sentence, since it has no ERC-20 at launch. `.jb` files carry it as `to: "sticky"`, both ways.
- [x] J11d Deployment check. Extras gains a "Deployment" card whose "Check deployment" dialog runs read-only checks of the chosen chain's wiring at one block (project, controller, revnet configuration, hook routing, shop hook bindings, store, factory, pricing, an optional operator's shop powers) and, apart from them, of the indexer's record. `src/deployment-check.js` (loaded on first use) is a hand port of the SDK's checker, pinned to that checker's own reports for 27 scenarios (`test/fixtures/deployment-check-vectors.json`).

## Plan refinement
- **Objective:** Juicescan names, edits and launches Sticky recipients the way juicebox.money does, and gains its deployment check.
- **System fit:** One module, `src/sticky.js`, owns the addresses, the group rule, the labels and the pre-sign check. The forms keep a Sticky row as the hook row it is onchain (hook: distributor, address: token, project id: group), so encoding, drafts and recovery are unchanged.
- **Reuse and simplicity:** No new record type and no new encoder path. A slot holding per-chain values is never Sticky, so one token is checked on every chain. No SDK.
- **Evidence and unknowns:** Addresses are hand-pinned from the Sticky repository (Sticky is not in deploy-all); `cast code` on Base and Ethereum shows both contracts have code. Group rule and labels follow the SDK's `v6/sticky`. Not sent on any chain.
- **Verification:** Unit and DOM tests (`test/sticky.test.js`, `create-sticky.test.js`, `splits-edit-sticky.test.js`, `.jb` round trip), Create rendered locally with live services blocked, the full `npm run check`, Codex until clean.
- **Resource budget:** One pull request for Sticky, one for the deployment check.
- **Authority and recovery:** Pull requests only; no merge word for this round yet.
- **Agent-system impact:** None.
- J11d kept as the SDK has it: a project on a retired controller generation reads "Custom / unsupported". Not run against a live chain; the dialog was not rendered in a browser (it needs a live project), its DOM test covers it.
- J11 not built: a different Sticky token per chain in one row (the row is refused per-chain values, as juicebox.money refuses them in a file). The split editor row was not rendered in a browser (it needs a live project); its DOM test covers it.

## 2026-11-15: Wallet balance gate in the position and market editors (J12)

- [x] J12a Review refuses a position or market edit the wallet cannot fund: gated on what the pool pulls, and on the whole cap when the edit burns to mint (the capped close settles the cap). One rule (`lpBalanceProblem`) for both editors, the wording juicebox.money uses.

## Plan refinement

- **Objective:** A re-band or re-fit the wallet cannot cover is refused at Review instead of reverting onchain.
- **System fit:** One rule, lpBalanceProblem in src/lp-edit.js, read by both editors; balances come from the existing readWalletTokenBalance.
- **Reuse and simplicity:** No new reader and no new dialog state; the refusal uses the editors' existing error path and juicebox.money's wording.
- **Evidence and unknowns:** juicebox.money EditPositionPanel and MarketEditPanel gate the same way (paysCap). Not gated: gas on a native pair, and a balance that drops between Review and send (the call then reverts).
- **Verification:** Unit test of the rule on both branches and on a failed read; full check.
- **Resource budget:** One small pull request.
- **Authority and recovery:** Pull request; jango asked for the gate, no merge word for it yet.
- **Agent-system impact:** None.

## Wallet and launch review fixes, 2026-12-03

## Plan refinement

- **Objective:** Display the full effective launch configuration, make caller splits intentional, bind valuation and selection to verified asset identity, and reject unrepresentable prices and amounts on applicable client surfaces.
- **System fit:** Follow forms, restored drafts, compiled network-specific terms, confirmation, and final wallet requests. Maintain compatibility with existing encoded splits and preserve each client's architecture.
- **Reuse and simplicity:** Use existing decoders, review components, chain address registries and exact conversion helpers. Trace entry points before extending shared logic.
- **Evidence and unknowns:** Inspect current main and each applicable user flow. Some clients omit features or implement exact checks already.
- **Verification:** Add targeted regressions for overrides, callers, colliding tickers, oracle failure, excessive precision and tier discount rounding. Independently review before pushing and merging and monitor PR checks.
- **Resource budget:** Parallelize by client and scope validation to affected features plus repo release gates.

- [x] Implement and verify applicable fixes.
- [x] Independently review the implementation before publication.

### Review

- Inspected the compiled per-chain launch and recovery calls, including Safe batches, stage payouts, fees, owner and split overrides. All three launch suites passed (68 tests).
- Verified caller and fixed wallet choices in the form, version 2 draft interchange, actual launch calldata and live split editing. Shop splits retain their distinct zero-recipient behavior.
- Verified canonical token identity across payments and oracle fallbacks, precise amounts, half-percentage discount entry and the effective shop price. Four payment suites passed (75 tests). The focused cross-feature run passed all 195 tests in 12 suites.
- Pinned deployment parity, contract-derived data, dependency graph, production audit, transaction inventory and JavaScript syntax passed. The production bundle meets the existing budget at 724,642 bytes gzip on startup and 2,165,562 bytes total. Full coverage and browser suites run as PR gates.
- Follow-up review traced core payouts, reserved distributions, and 721 shop payouts to their onchain destinations. All split writers now reject absent or zero custom hooks, and paid projects require a token beneficiary. Project balance additions still encode an empty beneficiary. Corrected the project-ID and wallet fixtures, then ran 110 tests across nine suites including multichain operator editing, shop encoding and launch review. Syntax and the transaction inventory passed again.

## NFT shop availability on the selected chain

## Plan refinement

- **Objective:** Display configured generic NFT collections, sell tiers only when that chain's current payment hook routes to the exact collection, and retain the shopper's cart if availability changes.
- **System fit:** The storefront, cart, preview and signing paths share collection identity and live eligibility. Existing wallet and Safe execution retain authority.
- **Reuse and simplicity:** Reuse shop-hook resolution, the chain cart and existing checkout UI. Keep native inventory presentation and submission intact.
- **Evidence and unknowns:** Start at main 336ac3f. Generic inventory includes inactive hooks. Revnet inventories omit ruleset metadata. Distinguish an unreadable route from permission to buy.
- **Verification:** Exercise inactive, replaced, unavailable, active and Revnet collections, stale carts, direct contributions and rereads at wallet submission. Run release gates and review the complete diff before pushing.
- **Resource budget:** One isolated worktree and Claude Fable implementation, bounded local checks plus hosted CI, no live payments.

- [x] Implement shop and checkout eligibility in all public entry points.
- [ ] Review the diff, run regression and release checks, then push and merge the verified PR.

### Review

- Source: `src/discover.js` (active hook read, collection-bound cart, shop tab and pay strip, checkout block, sale recheck before signing and sending) and `src/pay-preview.js` (no quote for items without a shop).
- Tests: `test/pay-card-submit.test.js` and `test/nft-cart-collection.test.js`. Written without a shell, so not yet executed: run them before the release checks.
- No switch-chain offer was built: nothing onchain maps one chain's tier to another's.

## Payment feed attribution

## Plan refinement
- **Objective:** Show who paid and any different token recipient compactly with comma separation, including truthful routing and missing-data labels.
- **System fit:** Trace the activity query, Pay event, transaction grouping, account links and all existing share/receipt consumers. Wallet behavior stays independent.
- **Reuse and simplicity:** Reuse indexed event metadata, existing account presentation and chain-specific deployed-contract identity.
- **Evidence and unknowns:** Bendystraw's from is the transaction sender and caller is the Pay event caller. Check payment semantics and preserve uncertainty when evidence is missing.
- **Verification:** Add behavior checks for direct, gifted, routed, relayed and ambiguous grouped payments, and verify query schema, browser rendering and repository gates.
- **Resource budget:** Use a fresh main worktree, one scoped implementation and independent review with bounded local workers.
- [x] Implement compact payment roles in the project feed and the account activity (the only two consumers; there is no activity share or copy surface).
- [x] Review the complete attribution diff and run targeted release checks. Validate the reviewed revision in the pull request.

### Review

The project and account feeds use the indexed terminal caller, transaction sender, token beneficiary and source project markers. A direct payment identifies the payer. Intermediated payments identify the route. Zero issuance uses neutral beneficiary wording unless a matched buyback remint establishes delivery. Unknown roles stay unattributed. Multiple payments only share attribution and memo when those agree. All roles derive from fields already available in Bendystraw without requesting transaction receipts.

Independent review covered historical activity records, transaction grouping and address navigation. Regression tests exercise direct, gifted, routed, fee-funded, zero-issuance, mixed-memo and legacy rows. Browser coverage checks both account links and responsive layout at four widths.

## Distribution caller selection copy

## Plan refinement

- **Objective:** Match the requested caller explanation on create and edit and confirm the option appears last.
- **System fit:** The current stage or verified onchain payout rules determine whether anyone can send a payout. Reserved distributions are permissionless.
- **Reuse and simplicity:** Use one help-text owner next to the shared caller label for both existing forms.
- **Evidence and unknowns:** Both source menus already place the caller last. The core terminal checks SEND_PAYOUTS when ownerMustSendPayouts is set.
- **Verification:** Check both menu orders, exact help text, the payout restriction and existing split tests; inspect the diff before merging after CI.
- **Resource budget:** Focus on the two existing hints and their current stage and ruleset inputs.
- [x] Verify both forms against their menu order and ruleset-specific copy.

### Review

The create and edit menus both list the caller last. The two focused UI suites passed all 22 tests. They cover reserved splits, permissionless payouts, restricted payouts and an unknown rule. Reviewed the draft flag and the edit chain’s existing ruleset read.

## Project pay card quote and amount

## Plan refinement

- **Objective:** Show the guaranteed project token amount once, show a USD hint only for verified router currency conversions, remove the redundant amount due row, and place the existing Shop preview immediately above About on Overview.
- **System fit:** Render the minimum from the prepared payment and reuse the verified token choices and selected quote. Preserve checkout totals, failure feedback, wallet balance and transaction review. The permanently mounted pay card must continue to identify inventory when the Overview tab is detached.
- **Reuse and simplicity:** Keep the existing pay card and amount hint owners. Remove the unused estimate predicate and retain distinct NFT quantity and credit information. Mount the existing preview in Overview using the same cart and browse actions.
- **Evidence and unknowns:** Each settled quote identifies its terminal. Existing quote reads establish the reached router and the currency delivered to the project. Unknown destinations and wraps have no conversion hint. The prepared minimum is the value passed to the wallet.
- **Verification:** Exercise mounted direct, routed and pass-through payments, precise minimum rounding, cart rows and the existing transaction review and error tests. Review the diff and passing hosted checks before merging.
- **Resource budget:** Use the existing payment fixtures and local dependency cache, then validate the submitted release revision in CI.
- [x] Update the receipt, hint and cart summary.
- [x] Verify Overview placement, All navigation and shared cart selection, including a project initially opened outside Overview. The two inventory suites passed 20 tests. Desktop and mobile Chromium both passed the native checkout and shared cart scenario.
- [x] Run payment regression checks and review the release diff.

### Review

The payment fixtures verify that the shown amount rounds down from the exact signed minimum, including zero and very small values. The selected quote controls the conversion hint, including when a buyback falls back to minting after a confirmed router conversion. Nine focused suites passed 136 tests on the combined checkout and media changes. Source syntax, transaction inventory and production bundle budgets passed.

## Fill an NFT cart from the amount entered

## Plan refinement

- **Objective:** Offer a single explicit action to add the highest-priced available items a typed payment can cover and keep any additional payment visible.
- **System fit:** Derive eligibility from the active checkout chain’s tier hook, direct price route, sale inventory, credit balance and collection overspending flag. Commit only to the shared cart and keep the ordinary quote and wallet review authoritative.
- **Reuse and simplicity:** Share the existing route price reader and discount/credit arithmetic, reserve checkout’s entered currency and amount on acceptance, and notify the cart once per accepted suggestion. An explicit item selection while adding to balance switches checkout to Pay and recomputes the amount from the verified cart.
- **Evidence and unknowns:** The hook accounts for restricted and eligible credits separately, reserves supply, and refuses overspending if any credit remains. Unknown prices, inventory and required flags cannot establish eligibility.
- **Verification:** Exercise price priority, available and reserved supply, discount and ID tie breaks, credit and exact-payment constraints, the 99-unit bound and actual rendered selection through the payment quote.
- **Resource budget:** Resolve the selected direct currency only, bound suggested quantities, share in-flight reads and use the existing checkout fixtures.
- [x] Verify that adding a shop item during a top-up clears the top-up and starts Pay with the verified cart price after credits. Removing an item leaves the top-up intact.
- [x] Build and verify the explicit cart suggestion for generic project payments.

### Review

The checkout ranks discounted prices descending, breaks ties by tier ID, and applies fresh funds and eligible credits to a maximum of 99 units. It pins stock, shop flags and reserve counts to the inventory block, refreshes expired offers, and invalidates stock after a confirmed purchase. One click uses the original payment amount. Manual cart edits restore ordinary checkout pricing. Both the suggestion and the filled cart show the additional payment and its shop credit. Six focused regressions passed, including a submitted-payment fixture and changed inventory after confirmation.

## Resolver artwork in the NFT shop

## Plan refinement

- **Objective:** Render Banny backgrounds and vector bodies in the shared Shop and Overview thumbnail path using the artwork identified by the resolver.
- **System fit:** Resolve artwork from the existing verified collection and route extracted media through the existing image loader and gateway fallback. Show a retry on the Shop card, detail and Overview preview when known artwork fails. Genuine absence keeps its placeholder, and retry must not select an item or open checkout.
- **Reuse and simplicity:** Apply the current resolver metadata decoder and image renderer to sampled fixtures. Reuse the existing source and retry paths when they already handle these SVGs.
- **Evidence and unknowns:** Base tier 5 and 6 supply single-image SVGs with IPFS asset CIDs, while the body has inline paths. The availability of the referenced files still needs verification.
- **Verification:** Exercise the exact background wrapper and retained inline artwork from metadata to rendered source. Verify any new artwork source against immutable onchain evidence before using it.
- **Resource budget:** Use local resolver captures and targeted rendering tests. Coordinate live file discovery across clients.
- [x] Verify the rendered artwork sources and gateway behavior.
- [x] Exercise image failure, retry and recovery in Shop and Overview while retaining compact checkout fallbacks.

### Review

Chromium displayed the Base resolver’s body, Work Station and Hay Field at 400 × 400 pixels when served the original files at their canonical gateway URLs. Both background files reproduced their onchain CID with `ipfs add --only-hash`. Juicescan already resolves the sampled wrappers and retries their image URLs. Public gateway delivery is tracked separately from this local rendering check. Shop cards, item details and Overview now offer Retry image when their image sources fail. Thirteen media tests and desktop/mobile Chromium checks passed, including recovery after an HTTP 503 and retry clicks that leave the cart alone.

## Larger Shop items in Overview

## Plan refinement

- **Objective:** Enlarge Overview’s square Shop preview tiles to 128px on phones and 144px from 640px.
- **System fit:** The existing Overview item owns its width, artwork scales with the square thumbnail and the strip already scrolls horizontally.
- **Reuse and simplicity:** Change the one item selector and reuse the existing 640px layout breakpoint.
- **Evidence and unknowns:** Only the Overview preview renders this class. The full Shop grid and checkout thumbnails use their own selectors.
- **Verification:** Measure the rendered item and square thumbnail in Chromium at the configured desktop, tablet, mobile and narrow viewports and check cart selection and overflow.
- **Resource budget:** Extend the existing shared-cart browser fixture, then run the hosted release suite before merge.
- [x] Update sizing and verify the responsive preview.

### Review

All four Chromium viewport tests passed. The 320px and 390px layouts rendered 128px tiles and the 768px and 1280px layouts rendered 144px tiles. Each thumbnail remained square and the shared-cart interaction and page overflow checks passed.

## Pay suggestion item previews

## Plan refinement

- **Objective:** Label a suggested cart “Paying this could get you”, show a compact thumbnail beside the quantity and name of each item and label the action “Add”.
- **System fit:** The selected quote and explicit cart insertion already own the budget, remainder and acceptance. Only the suggestion presentation and its collection-scoped access to display media need to change.
- **Reuse and simplicity:** Reuse the tier metadata resolver, compact checkout thumbnail styles, safe image loader and the existing disclosure for long lists.
- **Evidence and unknowns:** Before Add, the cart has no selected collection. Artwork and names must come from the suggestion’s collection, and missing or failed images need a deterministic fallback.
- **Verification:** Mount a payable suggestion with available and missing artwork, inspect quantities and exact copy, and run the cart acceptance, stale-quote and payment review tests. Verify narrow layout and disclosure for longer lists.
- **Resource budget:** Use the current shared-cart and tier image fixtures and the standard release checks.
- [x] Implement and verify the suggestion presentation.

### Review

The mounted cart tests verify the label, action, quantities, per-collection artwork, fallback and additional payment through confirmation. Chromium rendered 34px thumbnails at 320px and 1280px without page overflow. Eight distinct tiers, a long name, keyboard expansion and acceptance, broken artwork and a successful second gateway were exercised.

## Accept individual payment suggestions

## Plan refinement

- **Objective:** Show “Paying could get you”, one Add action on each proposed item and an Add all action for the remaining set, including a single item.
- **System fit:** Keep the manually entered payment when accepting an offer. Use the payment collection and verified price, availability, credits and account that produced the offer.
- **Reuse and simplicity:** Extend the existing suggestion and cart mutation flow. Keep campaign, manual cart and checkout behavior in their existing owners.
- **Evidence and unknowns:** Stock can change between clicks. An exact-payment collection may need several proposed rows before checkout can succeed.
- **Verification:** Check row then bulk, repeated or stale clicks, exact-payment collections, preserved amount and remainder, media fallbacks and narrow layout.
- **Resource budget:** Reuse the existing cart tests, browser fixtures and repository release checks.
- [x] Implement individual and bulk acceptance.
- [x] Review and verify the change before submitting it to the release checks.

### Review

The 77 mounted payment tests and 154 NFT tests passed. Independent mounted probes verified mixed credit, disappearing credit, and opposing discount changes during a stale individual Add. Chromium verified all eight rows, quantity-two acceptance, exact-payment completion, original amounts, fallback artwork, keyboard controls and overflow at 320px and 1280px. Deployment parity, transaction inventory, source syntax, production bundling and size checks passed.

## Larger checkout item artwork

## Plan refinement

- **Objective:** Give selected and suggested pay-card items 56px square thumbnails on phones and 64px from 640px, with a subtle 1px neutral frame around artwork and its fallback.
- **System fit:** Both 721 checkout row types and the equivalent Defifa cart use the same thumbnail class. Overview and Shop tiles have separate selectors.
- **Reuse and simplicity:** Adjust the shared checkout thumbnail rule and reuse the existing responsive breakpoint and theme border color.
- **Evidence and unknowns:** The present frame is 34px. Check border-box dimensions and the space available for item names and actions at 320px wide.
- **Verification:** Measure suggested and selected thumbnails at 320px and desktop width, verify the frame with good and missing art, and exercise Add and Add all.
- **Resource budget:** Use the current browser fixtures and PR checks for this small CSS change.
- [x] Update checkout thumbnails and verify both row types.

### Review

Chromium measured eight selected and eight suggested frames at 56px square on a 320px viewport and 64px at 640px and 1280px. All four sides of loaded, missing and recovered artwork had the 1px theme border. Long names wrapped, Add stayed aligned and Overview tiles kept their existing dimensions. All four viewport projects passed the focused Playwright regression. The production bundle passed its size checks.

## Unit prices in checkout item rows

## Plan refinement

- **Objective:** Show each suggested or selected item's unit price in smaller muted text below its name, including the applicable discount and the shop's pricing currency. Keep quantity, payment total and actions intact.
- **System fit:** Checkout renders verified inventory and the cart's matching collection. The shop owns unit price and currency formatting. Defifa has its own selected cart using its verified inventory and native formatter.
- **Reuse and simplicity:** Follow the shop's effective tier price and formatting functions. Use the same visual treatment on suggested and selected rows.
- **Evidence and unknowns:** Credits, route conversion and quantity can change the payment total, while tier price remains per unit. A switched collection or unavailable pricing must never provide an unrelated amount or a fabricated zero.
- **Verification:** Compare quantities over one, discounted and zero-priced items, a shop currency different from the payment currency, and unavailable pricing. Verify row layout and controls at mobile and desktop widths.
- **Resource budget:** Extend existing mounted checkout tests and browser fixture, then run the normal release checks.
- [x] Implement, review and verify checkout row prices.

### Review

All 166 mounted payment, cart and Defifa tests passed. Four Playwright viewport projects passed, and Chromium showed “3 USD” for one item and “2 USD each” for two discounted items paid in ETH. The amount field stayed at 0.0191 ETH through Add and Add all. Independent review verified that unknown pricing and other collections omit the subtitle and a verified currency ID 0 keeps its own display identity. The source, transaction inventory and production bundle checks passed.

## Additional suggestions for a retained checkout cart

## Plan refinement

- **Objective:** After adding, removing, or manually selecting items, use the payer's entered amount to suggest only additional affordable quantities under “Paying could also get you”. Preserve the amount through cart-only edits and keep existing choices visible while refreshed quotes settle.
- **System fit:** The cart owns selected quantities and collection identity. The hook's pricing, credits and remaining stock determine a valid combined selection. Checkout owns the quote bound to the exact payment inputs.
- **Reuse and simplicity:** Seed the existing highest-price-first suggestion calculation with selected quantities, consuming stock, quantity cap, funds and eligible credits once. Reuse the existing route, metadata, UI and stale-click checks.
- **Evidence and unknowns:** Cart and account changes can invalidate old terms. Exact-payment collections need the combined set to satisfy the hook. An explicit pricing currency ID 0 requires a verified conversion for a currency 1 payment. Check which transient renders replace stable selection rows.
- **Verification:** Exercise add, remove and amount-edit on a retained cart, manual selections, same-tier top-ups, exact payments, split credit eligibility, stock changes, quantity cap and missing price feed. Observe stable checkout feedback through a cart-only edit and verify fresh quote identity before review.
- **Resource budget:** Reuse mounted checkout and browser fixtures, compare behavior from the starting commit, and run the standard release checks before merge.
- **Credit receipt:** Replace the pay card's projected and selected remainder copy with a positive net increase in shop credits for the current selection, including a verified empty-cart payment. In shop pricing units this is fresh value the hook receives less the full discounted selected subtotal. Preserve the confirmation's entered amount and checks.
- [x] Fix retained cart pricing, suggestions and quote transitions.
- [x] Verify credit receipts against selected and empty carts, with success and failure cases.
- [x] Review and verify the behavior.

### Review

Reproduced the amount falling from 0.0071 ETH to 0.005 ETH on removal, followed by missing suggestions after editing it to 0.0091 ETH. Independent Chromium checks at 320px and 1280px verified the amount, retained artwork, per-row Add, Add all and the correct signed minimum after refresh. The receipt showed 4.1, 2.1 and 0.1 USD of new credit as items were added, and disappeared at exact cost. Independent economics and mounted checks covered reserves owed to the collection, missing and custom price oracles, pending credit changes, amount edits and repricing of a held tier. The production bundle, source checks and transaction inventory passed.

## Individual Add for suggested checkout items

## Plan refinement

- **Objective:** Remove the Add all control and the fixed inventory Checkout banner. Each row still adds that item's displayed quantity and preserves the payer's amount.
- **System fit:** The suggestion renderer owns its buttons. The inventory banner only scrolls to the pay card, which remains reachable in the normal page flow. The existing cart, hook checks and wallet review continue to own payment state and authority.
- **Reuse and simplicity:** Reuse each row’s Add and remove presentation and selection branches used solely by the bulk action.
- **Evidence and unknowns:** Today the renderer creates an extra button even for a single tier. Several mounted regression tests use it to build baskets.
- **Verification:** Exercise multiple rows and a final single row, a stale click, and the refreshed minimum and credits using individual additions. Select inventory and confirm the pay card shows it with no bottom banner at phone and desktop sizes. Run the mounted suite and release checks.
- **Resource budget:** Limit source changes to suggestion controls and the inventory banner with its orphaned styling. Migrate existing tests, review the diff, and merge after CI.
- [x] Remove the bulk action and verify individual Add.
- [x] Delete the inventory checkout banner and verify the shared pay card at responsive sizes.

### Review

126 mounted payment, cart and inventory tests passed. The final per-row cart update also passed 10 focused tests. Chromium at 320px and 1280px verified individual additions, exact quantities, retained payment, accurate credits and the refreshed confirmation. Four Playwright configurations verified that inventory changes update the pay card without a fixed Checkout banner. Source, transaction inventory and bundle checks passed.

## Confirmed project payment receipt

## Plan refinement

- **Objective:** After a successful project pay, replace the review with a compact receipt identifying the project, paid amount and network, confirmed items, tokens and positive earned credits when the receipt proves them, recipient when distinct, explorer and Done.
- **System fit:** The tracked transaction owner verifies receipt success. Pass its receipt to the existing pay completion callback, freeze display context at review, derive outcomes from matching events, then present them in the same dialog. Safe proposals, pending submissions and errors retain their existing states.
- **Reuse and simplicity:** Reuse the existing modal, Done and dismiss behavior, chain explorer, exact unit formatting and safe media rendering. Add one pure evidence decoder with ABI-backed tests.
- **Evidence and unknowns:** Terminal Pay is emitted before hooks and does not record a denomination. A partially filled router payment can refund its input. Display net input paid when proved, or independently verified destination units identified explicitly as received by the project. Routes and nested payments may have several emitters or projects. Bind evidence to this transaction, chain, project, terminal, token, beneficiary and hook, and omit uncertain outcome details. Recovery can return only an earlier payment hash, with a different draft.
- **Verification:** Exercise normal payment, empty outcome, event-proven assets, different beneficiary, mismatched or ambiguous evidence, proposals and pending or reverted results. Render narrow and desktop against the accepted receipt layout: project name, larger minted item artwork, labeled outcome amounts, keyboard dismissal and explorer, then run repository release checks.
- **Resource budget:** Read existing verified receipt logs in memory without another RPC or an indexer. Scope to project Pay, run focused tests first and use the hosted suite before merging.
- [x] Decode trustworthy payment outcomes and capture receipt context.
- [x] Render the confirmed payment receipt and exercise failure, pending and responsive states.
- [x] Review the implementation and run the local verification. The pull request and its required check record the release result.

### Review

The narrow and desktop Chromium checks exercised the actual receipt decoder. One payment returned 123 project tokens after the quote showed 91, with the correct item artwork and 4.1 USD in earned credits. Submitted and Safe-proposed transactions stayed pending. Missing evidence showed a concise confirmation and the correct explorer link. A recovered historical payment preserved the current cart. The source, reviewed transaction inventory and production bundle passed their gates. All 107 ABI-backed decoder tests passed. Three archived Base payments bound to their direct terminal and two external wrappers correctly failed to match. Replaying a recorded buyback settlement with a matching router envelope produced 17.879809783858258549 project tokens and 0.000614030443669543 shop credit. No wallets were signed in this verification.

## Shop item information and authority actions

## Plan refinement

- **Objective:** Label the public item facts Info and place the existing inventory mint first in the action section following Flags. Use Owner actions for projects and Operator actions for Revnets.
- **System fit:** The detail dialog already owns both sections and the mint button already opens the reviewed mint form. Retain the existing connected-account, authority, mint flag and supply checks there and all live checks downstream.
- **Reuse and simplicity:** Relabel existing sections and reorder the existing mint block. Keep inventory edits, media management, cart selection and transaction behavior intact.
- **Evidence and unknowns:** The existing Details title heads item ID, category and other facts. The action section is already below Flags, but its role heading lacks context and the mint control follows media and chain selection. Determine from mounted markup whether each role and unavailable control reads correctly.
- **Verification:** Mount the relevant shop item for both project types, check section and control ordering, and cover existing flag, supply and account gates. Run affected tests, source checks, transaction inventory and bundle checks. Review the diff before pushing.
- **Resource budget:** Change the dialog and its closest mounted test only, use the existing wallet and inventory fixtures, and avoid chain writes.
- [x] Label the public and management sections and reorder the existing gated mint action.
- [x] Verify role, order and eligibility and independently review the implementation. The pull request records the merge and hosted checks.

### Review

All 24 mounted inventory and mint tests passed, including the role headings, ordering, free-mint form, mint flag, available supply and disconnected visitor. The new regression failed on the original dialog. The item quantity row already shows just the stepper and sold-out state, with chain inventory in its own section. Source syntax, transaction inventory and production bundle budgets passed.

## Project-specific audit prompt

## Plan refinement

- **Objective:** Give signed-out or connected supporters a Copy audit prompt action beside the project logo, with a muted 12px outlined label, a 44px target, visible keyboard focus and clear clipboard feedback.
- **System fit:** The project header supplies its resolved route chain and chain-local ID. The prompt identifies that deployment and asks for verified project-specific evidence. The existing clipboard helper owns copying; the feature signs nothing and does no reads on click.
- **Reuse and simplicity:** Share numeric routes with projectHash, preserve the actual hosting origin and deployment path and discard query parameters and mutable handles. Use existing CSS colors, focus styles and clipboard fallback. Keep protocol and transaction prompts separate.
- **Evidence and unknowns:** Juicescan has no existing project audit action. The app may be served on an IPFS path or subdomain and chain-local IDs may differ. A missing verified ID must never result in the wrong project URL.
- **Verification:** Test signed-out copy, a different sibling-chain ID, a stale handle/query, IPFS paths, rejection and retry. Render the real header at phone and desktop widths with a long project name, inspect focus and geometry, and measure bundle size before release. Check deployed asset identity read-only.
- **Resource budget:** Use the existing project render and browser fixture without new RPC requests or dependencies. Review the diff before publishing the branch and merge the client PR after its suite passes.
- [x] Implement the numeric-route prompt and accessible header action.
- [x] Verify URL identity, copy recovery, responsive layout and release state.

### Review

All four responsive Chromium projects passed with a signed-out viewer on an IPFS path, a stale handle, mismatched home and route IDs, a denied clipboard, a successful retry and a missing verified route ID. Verified the 44px target, 12px outlined label, top alignment, focus and narrow-screen fit. All 33 related tests passed, alongside source syntax, wallet-boundary inventory and the production bundle size gates. The public gateway served revision a59c62f at verification time.

## Juicescan home and project share cards

## Plan refinement

- **Objective:** Give Juicescan a recognizable root card and generate useful, project-specific previews even when the visitor is on a static IPFS deployment. The shared link must resolve for a crawler without running JavaScript and for a person opening the project.
- **System fit:** Juicebox Center owns the stable /inspect route and project PNG renderer. Juicescan supplies the root artwork and points home and project OG/Twitter metadata to Center’s absolute image routes. Its HTTP server still responds to legacy project query links. The project header copies the verified numeric route’s chain and local ID, while opening a wallet and copying an audit retain their own context.
- **Reuse and simplicity:** Reuse pidOn, current route state, the existing clipboard and share-button patterns, and Juicescan’s actual brand assets. Keep the project-image endpoint compatible through a redirect to the single Center renderer. Remove duplicate image rendering and now-unused reads in the HTTP server. Replace the large default preview-only animation in dist with the new PNG.
- **Evidence and unknowns:** In 32f0361 static home metadata references a relative animated logo; hashes do not reach crawlers, and the only system share affordance launches wallets. Center confirmed /inspect/card.png and /inspect/<chain>/<id>/card.png. Test image fit at chat widths, logo/long-name fallbacks, unknown project and unavailable-indexer behavior, and numeric identity when the visited deployment differs from its home.
- **Verification:** Compare before/after full-size and 320–400px renders. Exercise crawler metadata, legacy image redirect, missing data and injection resistance. Check actual signed-out browser copy, preserved wallet/audit behavior, normal production gates and IPFS pin/retrieval for exact merged main. Check Center by fetching its public pages and PNGs when deployed.
- **Resource budget:** Render a single reusable root asset. Use one project renderer across consumers and reuse locked dependencies. Coordinate the Center route release before exposing new share links, then give the directory maintainer the verified CID.
- [x] Produce root and project card examples and implement the end-to-end share route.
- [x] Verify the user-facing renders and prepare the implementation for independent pre-push review. The pull request and release record cover CI, merge, and IPFS publication.

### Review

At 320px and 360px, the root card keeps its wordmark, peach artwork and purpose in view. All four Chromium viewport tests copied the verified sibling deployment’s Center link and kept the audit prompt pointed at the actual IPFS deployment. The hosted HTTP harness returned Banny Network metadata and the canonical Base #4 image for a crawler, and its legacy PNG endpoint redirected to the same image. Forty related unit tests, source syntax, transaction inventory and bundle budgets passed. The default 37 KB PNG replaces the previous 204 KB animation in the published distribution.

## Plan refinement

- **Objective:** Give Juicescan shoppers durable, chain- and collection-specific item links, a preview with artwork and share actions, and a voluntary payment share prompt after confirmation.
- **System fit:** Inventory and the project hash router own item selection. Center forwards the public inspect URL and renders metadata. The transaction owner alone settles payments and supplies confirmed purchase evidence.
- **Reuse and simplicity:** Use the existing tier card, media resolver, dialog, text copier, receipt decoder and Defifa verifier. Juicebox Money owns the legacy yo-yo; Juicescan keeps its existing payment progress display.
- **Evidence and unknowns:** Main 3a2023a has an item detail dialog without direct routes, a project URL copier, a text processing state, and receipt-proven quantities. Center changes are coordinated separately.
- **Verification:** Check valid and stale collection links, native and ordinary items, pending and settled states, purchase copy and share fallback. Render the shipped sheet in a browser, check sizes, and run relevant suites and the bundle budget.
- **Resource budget:** One local worktree with the pinned toolchain and fixture-backed payments. Measure any bundle change against this revision. No onchain transactions or releases.

- [x] Implement item routes and share previews.
- [x] Integrate confirmed sharing while retaining current pending visuals.
- [x] Verify and capture the browser preview.

### Review

Juicescan now copies stable item URLs for ordinary stores and Defifa. An item link opens the named collection and tier with an empty selection. A removed or replaced item has an explicit unavailable state. The share sheet shows resolved artwork and public sharing actions. Confirmed payment prompts link to the execution transaction, include quantities proved by the receipt, and omit the current cart from recovered payments.

Checks passed on Node 26.13.1: 331 relevant unit and integration cases; final native and project-router suites checked again after the account and tab transitions were tightened. Desktop and narrow browser runs covered 22 inventory/share checks plus two real-art screenshot captures. The unchanged 743,000-byte startup budget passed at 740,535 bytes gzip. Syntax, wallet-boundary inventory and diff checks passed. No wallet transaction, merge or deployment was performed.

## Plan refinement

- **Objective:** Align Juicescan’s confirmed receipt and payment share sheet with the requested branded layout, confirmed purchase art and conversational post. Present three right-aligned sharing choices with a working More options fallback.
- **System fit:** Receipt and Defifa verification own paid amounts, item quantities and beneficiaries. The share sheet owns copy formatting and optional external share actions. Existing wallet and receipt evidence gates continue to control their availability.
- **Reuse and simplicity:** Use the existing Juicescan favicon and share the receipt item renderer between the receipt and post preview. Keep the media, clipboard, native-share and Farcaster owners. Provide an email composer as a second fallback option.
- **Evidence and unknowns:** At 0272516 the stock check is a CSS pseudo-element, item art has a fixed frame, buttons use space-between, and the share post omits the confirmed amount. Unknown input amounts and recovered payments must remain honest.
- **Verification:** Exercise amount, articles, gifts, multi-item copy, missing details and the native/desktop share paths. Measure artwork aspect ratio, controls and responsive positioning at 320px and desktop widths, and run the client budget and relevant regression suites.
- **Resource budget:** Only receipt/share owners, scoped styles and owning test fixtures change. Use the pinned dependency set and isolated browser fixtures without an onchain payment.

- [x] Update receipt visuals, copy and sharing fallbacks.
- [x] Verify browser and receipt behavior, record results and commit locally.


### Review

The confirmed receipt and payment share sheet use the same item renderer. The receipt shows the Juicescan mark beside its heading, transaction metadata at the top left, and Done and Share payment together on the right. The post includes the verified amount and purchase when available. A gift names the other wallet as its destination without exposing its address in the post. Recovered receipts and payments without purchases show no artwork.

The 304 payment, receipt-reading and Defifa tests passed. The native checkout suite passed again after adding a check for its verified item artwork. Four browser checks exercised the shipping UI at 1280px and 320px, including the brand mark, centered intrinsic artwork and captions on both surfaces, action placement, gift wording, and native and fallback sharing. Startup is 741,072 bytes gzip against the 743,000-byte budget. Distribution budget, source syntax, wallet-boundary inventory and diff checks passed.

## Plan refinement

- **Objective:** Give each share action the same visible width and height, with a centered label, and verify expanded six-item receipts and posts.
- **System fit:** The share sheet owns the three anchors and buttons. Its stylesheet and gallery counterpart determine their geometry. Receipt verification supplies the six test tiers to the existing shared list renderer.
- **Reuse and simplicity:** Use one scoped CSS rule for all share-action controls and keep the existing right-aligned wrapping group and native disclosure.
- **Evidence and unknowns:** At e093c8f the controls have intrinsic text widths and different native line boxes. The screenshot shows the effect on Copy link. Verify actual rendered rectangles at desktop and 320px.
- **Verification:** Compare real browser button rectangles and label alignment, check fallback actions, then test both six-item surfaces before and after expanding their last two items. Capture the rendered example.
- **Resource budget:** Reuse the existing item and receipt browser fixtures and locked dependencies. Update the gallery stylesheet only and leave publishing to its owner.

- [x] Equalize and verify action geometry in the app and gallery.
- [x] Verify six-item receipt and post, log evidence and commit the app fix.


### Review

The three actions now share a width, touch height and centered label. The desktop preview measures 112 × 44px for each control. At 320px each measures 92 × 44px and the last control wraps against the right edge. Four production Chromium checks and two gallery checks passed. The six-item receipt and share sheet initially displayed four items. Both expanded to six with correct quantities, including two Work Stations and three DJ Decks. The post text included all six. The expanded screenshot captures fit the full action rows. The focused checkout regression and startup bundle budget also passed at 741,119 bytes gzip against 743,000.

## Plan refinement

- **Objective:** Present every confirmed purchase in one horizontal strip on the receipt and share preview, with a thin outline around each artwork silhouette and its quantity below.
- **System fit:** The confirmed receipt and payment share sheet consume the shared item renderer. The gallery mirrors that renderer using its sample basket. Receipt evidence, text and share actions remain owned by their existing modules.
- **Reuse and simplicity:** Replace the cutoff and disclosure with one native, keyboard-focusable list. Scope an alpha-aware CSS filter to the images and reserve a little space for their outlines.
- **Evidence and unknowns:** At a0e1876 the two-column grid overflows into a disclosure after four items. Original Banny backgrounds and transparent clothing provide distinct tests for the outline.
- **Verification:** Check all six items and quantities in both surfaces, native keyboard and horizontal scrolling at desktop and 320px, single-item centering, original image proportions and unclipped outlines. Recreate the two sample captures and run the bundle budget and checkout regression.
- **Resource budget:** Reuse the shared receipt renderer, gallery fixture and existing browser harness with local sample assets and dependencies. Commit only Juicescan production changes.

- [x] Update both renderers and the focused receipt regression.
- [x] Verify both surfaces and recapture the previews.


### Review

The receipt and share sheet use one native horizontal list containing every confirmed item. The artwork has a one-pixel alpha contour and retains its proportions. Single purchases stay centered. The six-item fixture scrolled from Work Station to Lightsaber using keyboard and wheel input at 320px and 1280px. Both gallery surfaces passed the same checks, including all nine units in the post and the single-item regression. Both screenshot captures now show the strip. All 304 payment, receipt and Defifa checks passed. Startup remains below the 743,000-byte gzip budget at 741,157 bytes.

## Plan refinement

- **Objective:** Put a compact, visible rectangular frame directly around each purchased image in the receipt and payment share.
- **System fit:** Both views use the purchased artwork stylesheet. The gallery mirrors this single rule and keeps the horizontal item list and caption behavior.
- **Reuse and simplicity:** Replace the shadow filter with a one-pixel warm muted border on the image. Keep its current intrinsic sizing and padding.
- **Evidence and unknowns:** The user selected a rectangular image boundary after inspecting transparent clothing. The six-item sample includes the suit, coat and opaque scenes.
- **Verification:** Check computed bounds and frame on single and multi purchases at 320px and desktop. Check keyboard and wheel scrolling through the last item, and refresh the real-client captures.
- **Resource budget:** Reuse the locked dependencies and existing browser fixtures. Limit changes to the artwork rule, lesson and verification record.

- [x] Apply the chosen frame in the app and preview; verify and capture the new appearance.


### Review

The image element has a warm 1px rectangular border and zero padding. Four real-client browser checks covered receipt and payment share at desktop and 320px. The single non-square image retained its 2:1 content ratio and centered position. Both six-item strips preserved quantities and keyboard and wheel scrolling through the last image. Gallery checks passed for both sizes and the images of the Astronaut Suit and Doc Coat appear fully inside their frames in the refreshed share capture. The startup bundle passed at 741,156 bytes gzip against the 743,000-byte budget.

## Plan refinement

- **Objective:** Restore the cached-subtab regression check and native browser harness on PR #170 so the shop changes can merge into main after CI.
- **System fit:** The cached tab restores its route handler before a linked shop item reopens. The check still expects a single-statement branch. The native browser fixture also intercepts DOM helper imports needed by the shared payment sheet.
- **Reuse and simplicity:** Update the existing assertion for the new cached branch and explicitly cover the shop route continuation. Restrict the native fixture’s wallet stubs to the native action consumer and retain the real share sheet helpers.
- **Evidence and unknowns:** CI run 48570980521 passed 3,105 tests and failed one source-text expectation in open-first-views. The recorded assignment still runs before the new item routing. A full local browser run found 12 native-fixture bundling failures caused by missing UI exports.
- **Verification:** Run the affected unit suites and all four native browser viewports, then let GitHub complete the full pull-request workflow, then verify the merged commit on main.
- **Resource budget:** Use the pinned local dependencies for the focused check and one remote CI run for integration.

- [x] Update and verify the cached-subtab regression.

### Review

The cached-tab assertion checks restoration and the shop route continuation inside the cached branch. The existing inventory navigation test also exercises switching away from a linked item, restoring it and routing to another item. All 30 route and inventory tests passed locally.

- [x] Verified all 12 native browser scenarios at desktop, tablet, mobile, and 320px, including a restored cash-out carrying its transaction kind and hash and offering no payment-sharing action.

## Pre-sign audit questions

## Plan refinement

- **Objective:** Ask signers only for their intended outcome and relevant choices in ordinary language. Have the reviewer verify routing and report material missing evidence before a verdict.
- **System fit:** The pre-sign dialog copies a payload-backed prompt. The contract inspector copies a form-backed prompt. Both use sign-audit.js, which owns shared pre-sign checks and can own their intent instruction.
- **Reuse and simplicity:** Replace the mandatory quiz and remove the inference of intent from UI values. Keep exact payloads, explorer and verified source checks, explicit approval scope and verdicts in their existing owners.
- **Evidence and unknowns:** The existing dialog mandates two to four questions and prints technical checks as questions. The inspector explicitly guesses intent from the action and values. A missing wallet request or unverified technical detail must remain unresolved.
- **Verification:** Exercise the clipboard action and the inspector prompt, asserting the same user-facing interview and independent verification of route and permissions. Check syntax and the built bundle budget.
- **Resource budget:** Use the existing prompt test, one pair of local fixture inputs and the lockfile-matched dependencies. The change affects review instructions only.

- [x] Update and verify both pre-sign prompt entry points.

### Review

The full production-configured check passed with 3,107 unit tests, 164 browser cases, deployment parity, live schema checks, coverage and bundle budgets. A signed-out Chromium session opened Pay a project and copied the revised review prompt. The batch clipboard test verifies exact call data and preserves an unknown outer value.

## Publish the Juicescan audit update

## Plan refinement

- **Objective:** Land the prompt after the shop feature and the requested SDK release, then publish both Juicescan features together on the live Center directory.
- **System fit:** Juicescan maintains its own audit instructions and has no SDK dependency. CI owns the merge gate. The established IPFS publisher owns the immutable client build, and Center owns the public directory pointer.
- **Reuse and simplicity:** Replay the single prompt commit on fresh merged shop main. Reuse the checked source and normal Filebase and Pinata publisher, then update only Center’s verified CID reference.
- **Evidence and unknowns:** The SDK release and Juicescan shop PR #170 are in flight. Require the published SDK signal before merging the prompt change; no SDK dependency or wallet transaction is needed by Juicescan.
- **Verification:** Run exact-head CI, the full pre-publish gate, compare published bytes with the built app, and follow the production Center link. Inspect a copied audit prompt without signing.
- **Resource budget:** Share the single client publication with the shop work. Coordinate the directory pointer with the owner of the existing Center release and retain the old CID for rollback.

- [ ] Merge the prompt after verified dependencies and CI.
- [ ] Pin the final checked client and verify live serving.

## Payment fee-return advisory

## Plan refinement

- **Objective:** Remove the fee-return notice and its estimate, polling and button override from ordinary and shop payments.
- **System fit:** executeTransaction attaches a feeCall only for eligible operations. A pay transaction’s calldata and metadata already distinguish an ordinary payment from buying tiers. Other fee-bearing operations use the same panel.
- **Reuse and simplicity:** Remove pay from the existing eligibility list so the review never mounts the advisory on a payment. Leave payment amounts, route checks, signed bytes and confirmations with their existing owners.
- **Evidence and unknowns:** The fee module starts its RPC check and watcher on mount. The project checkout uses pay for both plain and shop metadata; Defifa’s native mint does not use the fee advisory.
- **Verification:** Exercise both payment payloads and an eligible held-fee action through executeTransaction and the confirmation boundary. Check preserved calldata and run the full local and hosted release gates before publishing one client.
- **Resource budget:** A single eligibility edit and one parameterized regression. Reuse the currently open prompt release PR and immutable release steps.

- [x] Verify ordinary and shop payments skip the fee-return check and held-fee actions keep it.

### Review

Both a plain payment and a purchase of tier 5 reproduced the unwanted advisory before the eligibility change. All three confirmation tests now pass, including held-fee processing. Each asserts the reviewed calldata against the encoded terminal call.

## Plan refinement

- **Objective:** Show “Same as price” in Item Info only for a verified price-based voting rule; retain explicit counts, zero, and unavailable values.
- **System fit:** The ordinary tier store supplies effective voting units but leaves the mode out of tier flags. The original AddTier log contains useVotingUnits. Bendystraw's addNftTierEvents can locate the transaction for the exact chain, project, collection and tier.
- **Reuse and simplicity:** Resolve the creation receipt on opening the detail for an ambiguous count, using the existing indexer, public client and generated event ABI. Preserve the onchain numeric fallback when provenance cannot be verified.
- **Evidence and unknowns:** Work Station's Base creation transaction is indexed at 0x604503a103240afe381534db5a5f7264a1ea7862cafec1c253a58d1efa0e89a3. A custom count can equal its price; numbers alone do not prove the selected rule.
- **Verification:** Exercise the normal item detail entry with matching and unrelated receipts, inherited, custom equal to price, explicit zero and unavailable values. Confirm the live Work Station event, focused tests, source syntax and the startup budget.
- **Resource budget:** One optional read of the indexed transaction locator and its onchain receipt while opening an affected item. No bulk history scan, transaction or new dependency.

- [x] Show the verified voting rule and exercise item detail provenance.

### Review

The Work Station locator query returned its Base transaction, and the decoded creation event matched the collection, tier 5, its price and useVotingUnits=false. The item detail displays “Same as price” only after reading that evidence. Custom units equal to price, explicit zero, unrelated events and unavailable provenance retained the correct numeric or unknown result. All 26 item detail and inventory tests passed. Source syntax and wallet-boundary inventory checks passed. Startup is 741,376 gzip bytes against 743,000.

- [x] Verified the exact text “Same as price” at the item detail entry in the six-case voting provenance regression.

## Plan refinement

- **Objective:** When a payment offers both retained shop credit and items, present them as alternatives in one introduction above those items. Preserve each standalone result.
- **System fit:** The current checkout computes eligible credit and item suggestions independently and refreshes feedback after cart, currency, price or amount changes. Combine only results belonging to the same rendering.
- **Reuse and simplicity:** Reuse verified pricing, availability, quantities and checkout controls. Change presentation only and use the verified number of offered units for singular or plural wording, as Revnet does for a row with multiple units.
- **Evidence and unknowns:** Either asynchronous read can resolve first. An absent, failed or outdated quote cannot support the combined claim.
- **Verification:** Exercise ordinary checkout with one and several options, partial cart acceptance, standalone results and a changed amount or route. Run the full checkout suite, source checks and startup budget.
- **Resource budget:** One feedback presentation change and focused assertions in the existing checkout suite, with no additional network or wallet requests.

- [x] Combine both verified results and verify checkout recalculation and independent results.

### Review

All 114 checkout tests passed. Controlled payment and stock reads verified both orders of arrival, including the standalone credit and offer while the other result is pending. Cart edits, amount changes and conversion quotes updated the credit and remaining items. One offered unit reads “this item” and multiple units read “these items.” The source and transaction inventory checks passed. The production startup bundle is 741,503 gzip bytes against 743,000.

## Plan refinement

- **Objective:** Show the exact requested introduction above available items for both one and multiple units.
- **System fit:** The checkout already resolves credit and item availability separately. Their existing presentation callback owns this wording.
- **Reuse and simplicity:** Keep the formatted amount and symbol and simplify the existing heading update and its private result.
- **Evidence and unknowns:** The current payment checkout tests cover both quote arrival orders, standalone credit or offers, quantities and cart changes.
- **Verification:** Assert the exact requested wording in those existing checks, then verify the merged build and official IPFS directory.
- **Resource budget:** One presentation edit, the corresponding existing expectations, and the normal release pipeline.

- [x] Verify checkout wording and retain standalone behavior before publishing.

### Review

All 114 checkout tests passed, including both quote arrival orders and single- and multi-unit offers after amount or cart changes.

## Plan refinement

- **Objective:** Protect 100% of quoted beneficiary issuance when an ordinary or NFT payment does not use a buyback. Apply market slippage only when a buyback affects the return, with matching checkout, review and audit wording.
- **System fit:** The project and component pay interfaces share the native prepareUserPay mirror. Its minimum feeds calldata, and the quote basis must also reach the project review, labels and retry affordance. Center's published pointer delivers this static client.
- **Reuse and simplicity:** Follow the upstream SDK's verified minimumBasis decisions and existing pool-spec parsing, metadata and quote error paths. Use this same prepared result throughout the interface and never recompute a minimum in a view.
- **Evidence and unknowns:** Ethereum project 13's successful 0.01 ETH, tier 1 payment issued exactly 100 GLAMSTERDAMNED. Existing preparation currently floors the no-buyback terminal output. Routers and undecodable buyback specs require separate evidence and current failure semantics.
- **Verification:** Check plain, SOS NFT, no-op and actual buybacks, router conversions, failed reads, quote retry, signed calldata and review. Run the native suite, release CI and bundle checks; verify immutable publication and public Center routing without a real payment.
- **Resource budget:** Work from clean main, keep the native SDK mirror and its focused vectors, reuse the distribution build and pin tools, and coordinate one verified Center pointer update.

- [x] Align native payment preparation and examples with the upstream policy.
- [x] Verify checkout presentation and unsigned terminal calldata.
- [ ] Pass release gates and verify publication.

### Review

The Ethereum pre-transaction state at block 26,601,408 reproduced the SOS tier 1 purchase. The historical transaction required 99 GLAMSTERDAMNED. With the updated client, the same purchase required 100 and returned 100 in an eth_call simulation. On all 139 recorded preparation vectors, amounts, basis, metadata and refusal outcomes matched the independent SDK revision 743b34f. The mounted checkout distinguished 100 issued tokens from a 99-token market minimum through the review and wallet request. The same mounted entry displayed and sent 100 when a two-route execution proved the return after both initial previews showed zero.

## Plan refinement

- **Objective:** Keep each supported direct and Relayr wallet journey interactive through signing, single funding and verified settlement, including an existing paid bundle on return.
- **System fit:** Native payments, direct owner writes and Safe proposals retain their own wallet/receipt paths. Forwarded launches and project actions sign per destination; raw deployments and queued Safe executions send their existing prepared calls. Relayr's poll binds UUIDs and requests; destination RPC proof and the action's postconditions establish completion.
- **Reuse and simplicity:** Use existing dialogs, quote chooser, receipt card, returning session, destination proof and network labels. Place shared per-destination display evidence at the polling boundary, retaining exact onchain verification for final settlement and fresh RPC checks on resume.
- **Evidence and unknowns:** The paid poll returns only after every reported success, compresses missing records and retries by timer. Card consumers use positional chain labels and some label reported success as deployed. Trace live callers and tests before altering progression or storage.
- **Verification:** Test second destination reporting first, a delayed or wrong receipt, incomplete and disappearing records, recovery, explicit funding choice and one simulated send. Exercise live timers and input in a mounted pending payment, then check settlement and all affected callers.
- **Resource budget:** Divide the existing UI owners among scoped investigations in this worktree, with one bounded test worker per owner. Keep the patch to demonstrated gaps, reuse existing release checks and leave publication to the release owner.

- [x] Verify actual supported paths, pending input, signing and funding controls.
- [x] Show independently proven destination receipts on the correct chains and preserve recovery.
- [x] Run scoped suites and verify the production-configured startup budget.
- [ ] Verify hosted checks on the release commit before publishing.

### Review

Two Chromium viewports accepted clicks, keyboard input and twelve timer ticks while checking the direct transaction. The Relayr browser replay required an explicit funding selection, showed Base confirmed while Ethereum was absent and kept Ethereum pending until its matching canonical receipt arrived. Launch and owner tests exercise sequential wallet requests, duplicate funding clicks and resuming the original paid bundle. The source, wallet-boundary inventory and bundle-size checks passed.

## Plan refinement

- **Objective:** Ship the verified payment changes within the production IPFS startup budget, and let a payer start a second identical native item checkout without the previous success notice.
- **System fit:** Receipt proof is needed only by submitted Relayr writes. Direct checkout's previous success is presentation state. The pending write journal and current review retain authority over the next send.
- **Reuse and simplicity:** Load the existing destination receipt verifier on demand. At the existing native amount/cart editing boundary clear only the prior success line. Retain the original simulation, review and hold logic.
- **Evidence and unknowns:** The approved release configuration measures 743,324 gzip bytes against a 743,000-byte ceiling. The second identical purchase already asks for its own review and returns a different wallet hash, but the first transaction's inline result survives cart editing.
- **Verification:** Recheck the exact deploy configuration before pinning, verify two independent identical purchases, rerun affected and complete hosted suites.
- **Resource budget:** One on-demand implementation module, one pay-presentation change, existing tests and production build checks. No budget change.

### Review

The production build loads 742,806 gzip bytes at startup against the existing 743,000-byte ceiling. All 178 affected checkout, Relayr and recovery tests passed. The mounted checkout accepted a deliberate second purchase of the same items at the same amount, with a fresh review and its own mined transaction hash.

## Plan refinement

- **Objective:** Keep a payout's exact reviewed call available when its optional fee return cannot be estimated, and finish the verified receipt without a future wallet prompt.
- **System fit:** Native payout preparation checks the limit, simulates the amount, and supplies the minimum to the reviewed call. The shared fee panel provides advisory return evidence, and the transaction sequence receives success after receipt verification.
- **Reuse and simplicity:** Render the existing fee watcher only for a meaningful estimate and use the existing wallet-step completion flag to retire its introduction. Keep each transaction's existing agreement, simulation, and receipt proof.
- **Evidence and unknowns:** Juicescan main b253ef1 carries the unavailable message and alternate action. The shared sequence retains its wallet introduction after completion. Check transitions for lost quotes, still-pending calls, and repeat reviews.
- **Verification:** Exercise a mounted review with unavailable, ready and fallback results, including the transition from review to settled. Check release gates, both matching provider pins and the official Center link without submitting a wallet transaction.
- **Resource budget:** Work from current main, use the existing monitor, sequence, release build, and directory publisher. Keep release changes to the client and its official Center pointer.

- [x] Correct optional review and completed sequence transitions.
- [ ] Verify the changes with the existing tests and release checks.
- [ ] Publish and verify the Juicescan release and official pointer.

### Review

The mounted payout review kept its 0.99 ETH minimum and required agreement before enabling Confirm & send with the optional estimate pending or unavailable. All 57 focused tests passed, including a fresh fallback after a ready estimate. Verified completion hid the wallet-step introduction and removed pending status. The production build used 742,803 gzip bytes at startup against the existing 743,000-byte limit.

## Plan refinement

- **Objective:** Correct aggregate payout attribution in the Juicescan project and account activity feeds alongside the payout review release.
- **System fit:** The indexed sendPayoutsEvent identifies the caller or transaction sender. Its shared activity row can display that initiator with the paid-out total. Payout recipients require independent split evidence.
- **Reuse and simplicity:** Keep the existing event mapper, chain explorer and address renderer. Use the payout row type to identify its actor role in the shared feed.
- **Evidence and unknowns:** Both project and account activity currently label the aggregate event's caller as the recipient. This event supplies no recipient allocation.
- **Verification:** Render an indexed event with distinct caller and sender and the legacy sender-only form. Assert the recipient wording is absent and the correct initiator is linked. Repeat source, production budget and hosted release checks.
- **Resource budget:** Extend the existing attribution suite and release pull request, then use the single verified production pointer.

### Review

All 88 focused tests passed. The activity card linked the indexed caller, used the sender on older rows and omitted its actor line when both were missing. The production-configured build used 742,861 compressed startup bytes.

## Plan refinement

- **Objective:** Explain treasury cash outs disabled by a 100% tax to ordinary holders on deployed V6, including Juicebox SOS.
- **System fit:** The Accounts row and cash-out form consume one read-only classifier. The reviewed call and simulation remain authoritative for executable routes.
- **Reuse and simplicity:** Reuse the deployment registry, hook ABIs, existing holder and route checks. Consult the wrapper only for its own active rules.
- **Evidence and unknowns:** An official deployer exempts registered bridges and delegates active cash-out hooks. Any unverified or custom configuration keeps its existing quote path.
- **Verification:** Exercise disabled, bridge, active hooks, incomplete reads and changing networks, then build, run release checks, and verify both public replicas and the official link.
- **Resource budget:** Read wrapper state only for an active canonical wrapper at maximum tax. Keep auxiliary reads at one block.
- [x] Implement and verify the Accounts and cash-out presentation.
- [ ] Merge and publish verified build and Center pointer.

### Review

Read-only checks at Ethereum block 26602939 classified project 13 as treasury-disabled for the connected ordinary holder. The project row, project dialog and standalone form share the rule. The focused suites passed 45 tests, including hook delegation, bridge exemption, stale/malformed configurations and block-pinned contract arguments.
The production-configured browser displayed “200 GLAMSTERDAMNED” and “Disabled” in Accounts and the 100% tax explanation in the cash-out dialog. The regular cash-out action now reads only the NFT identity needed to choose the form, and its disabled explanation can appear before a slow surplus or fee read. The mounted form test verifies its button stays disabled through that failure.

## Current owners in Permissions

## Plan refinement

- **Objective:** Show the owner and its actual project and wildcard grants on each deployment. SOS must not list a previous owner's operator or offer to edit that grant.
- **System fit:** JBProjects.ownerOf on each chain is authoritative, including REVOwner for a Revnet. Bendystraw enumerates grants for that account and deployment. A missing read leaves that chain unknown.
- **Reuse and simplicity:** Use one paginated query for both scopes, the existing deployment map, permissions editor and chain labels. Isolate the grant reads from the startup bundle.
- **Evidence and unknowns:** The current list queries project rows from all grantors and combines their permissions before checking ownership. The editor currently selects the home owner for every chain.
- **Verification:** Cover ownership transfers, grantor changes across chains, wildcards, partial reads and editing. Run local tests, size gate and CI. Verify served release bytes on both gateways and the official Center link.
- **Resource budget:** One owner read per deployment; independent chain and scope queries run concurrently. No wallet transactions. Reuse the existing release path.

- [x] Filter and group current grants, show verified owners and scope edits.
- [ ] Run regression and release checks, publish, and verify Center.

Review: The built SOS Owner tab displayed jango.eth using live chain and indexer reads, with no splitsbankrbot.eth row or edit button. The 88 focused tests passed and startup is 741,701 bytes compressed.

## Plan refinement

- **Objective:** Keep selected NFTs immediately below the quoted return, with “and” only for a verified token-and-item return. Place remaining optional purchases and Add buttons afterward. Let desktop project activity use space beside a tall active tab.
- **System fit:** Juicescan already computes all cart offers, net credits and exact payment data. Only their presentation and the existing desktop feed height calculation need changing.
- **Reuse and simplicity:** Reuse nftBlock, appendReceipt, renderNftSuggestion and sizeActivity. Keep the short-history intrinsic height, scrollable feed, footer and existing mobile Latest tab.
- **Evidence and unknowns:** The suggestion placeholder is inserted before the token amount today; the desktop activity cap is independent of actual tab height.
- **Verification:** Test the selected item and optional Add together, loading or missing token return, stable receipts, and resizing a long and short history. Verify the public release with no wallet actions, matching dual pins and Center routes.
- **Resource budget:** Reuse existing fixtures and CSS. Avoid new dependencies, network reads and duplicate cart logic.

- [x] Adjust and test preview order and desktop activity sizing.
- [ ] Verify and release the merged build through the official link.

Review: All 120 mounted payment tests passed. Chromium checked the desktop activity feed growing beyond its ordinary scroll cap, shrinking when details collapse, and keeping a one-event history compact. The bundle passed its compressed startup budget.

## Plan refinement

- **Objective:** Hide reserved-recipient editing when the displayed ruleset reserves nothing. Keep editing for positive rates, including a first recipient, and separate the payout edit button from its recipients. Group the cash-out scope with the hook switches, ending with the hook identity.
- **System fit:** Use the current selected chain and ruleset in the Rulesets view and the project ruleset in its Owner shortcut. The transaction editor retains its current onchain verification.
- **Reuse and simplicity:** Reuse the decoded `reservedPercent` and existing split footer styling without new reads.
- **Evidence and unknowns:** The reserved editor currently appears independent of rate at both entry points. Payout editors use a six-pixel inline margin.
- **Verification:** Cover zero and positive rates in the actual views with empty recipients, run related regressions, and check the production bundle.
- **Resource budget:** Reuse the open Juicescan PR and release. No additional package or onchain action.

- [x] Verified zero and positive-rate action visibility in both rendered views, including empty groups. Ruleset scope and hook order passed. Split edit footers have 12 px of separation. All 60 focused regressions passed and the production startup budget passed at 740,793 bytes.

## Plan refinement

- **Objective:** List each deployment under Payouts, then Surplus allowance, with each action bound to its displayed chain and accounting token.
- **System fit:** Extend the Funds tab’s existing chain snapshots. Render splits for each local project and selected token, then open the existing checked, simulated action with its chain selected.
- **Reuse and simplicity:** Reuse the existing balances, remaining limits, split routing, owner verification and transaction modals. Retain horizontal space for amounts on mobile and the existing token tabs.
- **Evidence and unknowns:** The balance table already spans chains but both access sections use the home project. Current actions choose the first chain. Show missing contexts and failed reads explicitly.
- **Verification:** Test a single chain, distinct sibling project IDs, limits, recipients and remaining allowances, row-scoped actions, and isolated failures. Verify the rendered deployment and production build with read-only checks.
- **Resource budget:** Start reads concurrently, reuse a single snapshot per supported chain, and avoid a second release when the neighboring PR can be included without delay.

- [ ] Implement, verify and release inline treasury sections.

Review: Two mounted regressions verified Ethereum and Base with distinct project IDs, rates, recipients and owners, the Base action modals, a failed sibling, and a compact single-chain view. All 41 focused tests passed; startup size is 739,651 bytes compressed.

## Plan refinement

- **Objective:** Give the chain heading, limit and payout recipient table more room on phone and desktop.
- **System fit:** The Funds renderer supplies independent chain sections and actions. Only the presentation of verified readings changes.
- **Reuse and simplicity:** Use the existing heading and recipient table selectors.
- **Evidence and unknowns:** The released stylesheet specifies 6px below the chain and 4px before the table. Check geometry using the live SOS project.
- **Verification:** Measure 8px and 16px gaps in Chromium at 390px and 1280px, run treasury tests and CI, then check the published stylesheet and Center link.
- **Resource budget:** Keep the patch in CSS and reuse the dual-pin release and browser checks.
- [ ] Verify and release the more spacious rows.

Review: Verified 8px from heading to limit on all eight rows and 16px before the Ethereum and Base recipient tables in Chromium at 390px and 1280px. Treasury action regressions and production bundle limits passed.
