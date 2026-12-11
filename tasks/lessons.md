# Lessons

- **Preserve raw decimal text and focus through form renders.** A number input rebuilt on every keystroke loses its trailing decimal point and focus. Use a text input with a decimal keyboard, central conversion/validation, and scoped focus/caret restoration when dependent controls require a full render. Prove sequential typing, mid-value edits, native unit clicks and one-click navigation in Chromium; retain existing split locks while custom text is incomplete. (2026-10, kmac88 custom ruleset duration feedback.)

- **Never chain two range-based `sed -i` deletes on one file** — the first edit shifts line numbers, so the second range is wrong and silently clips a neighboring function. Use the Edit tool, or one grep-anchored deletion. Catch: build + `vitest` immediately after a structural delete. (2026-06, removing an orphaned fn in discover.js clipped `infoItem`.)

- **Validate API numeric fields against their display domain.** Safe integers can still exceed ECMAScript Date bounds; reject unsupported timestamps before pagination state changes. Preserve tiny positive chart densities rather than imposing a visual floor, and explicitly label missing stake/recipient attribution. Receipt count coherence and partial-record rendering are enforced by the Entries parser/render regressions. (2026-10-11, Defifa Entries review.)

- **Keep market copy plain and keep audit identity in audit details.** Do not use middot separators in visible copy; native ranges captions stay concise, without snapshot blocks. Remove redundant header glossary links rather than adding presentation switches. Native-caption and visible-copy regressions enforce this preference. (2026-10-11, user presentation correction.)

- **Protocol identity is not application identity.** A verified Defifa hook supplies tier names, per-tier prices, supply and lifecycle state; it does not prove Metalog numeric ranges or justify Metalog navigation. Keep generic NFT displays free of curve information and API clients. Mixed-price/nonnumeric-name and consumer-independence regressions enforce this boundary. (2026-10-11, user scope correction.)

- **Audit ancillary RPC clients as well as the main project reader.** ENS lookups in address fields and connected headers must use the shared mainnet client, preserving explicit user overrides. Real viem forward/reverse HTTP regressions enforce Center defaults and prevent a dedicated provider from bypassing the policy. (2026-10-12, connected-wallet live proof.)

- **Protocol-specific calldata does not imply protocol-specific checkout styling.** Native Defifa uses the existing shop preview, cart, tier cards and payment layout; isolate differences in the submission adapter, phase/quote evidence and review text. Enforce a preview-and-cart parity regression rather than replacing the purchase surface with a navigation-only link or quantity table. (2026-10-12, user checkout correction.)

- **Qualify action-absence regressions in a phase where the old action would exist.** A closed mint phase cannot prove removal of a duplicate mint form. Revert the owning caller and confirm the regression fails, then restore it; source review and passing fixtures alone do not prove the gate catches the bug. (2026-10-12, Cash out presentation review.)

- **Connection is part of the draft lifecycle.** Never restore values captured before an awaited wallet connection over edits made while it waits. Preserve the existing visible draft through redraws and prepare from its latest getter; event and no-event regressions enforce this without another state machine. (2026-10-12, shared checkout connection review.)

- **Successful metadata does not prove decodable artwork.** Creator SVG can contain malformed XML despite a valid data URI. Keep gateway retries in the shared media source owner, then restore a placeholder on final image failure across cards and selected thumbnails; never leave a broken icon or rewrite creator SVG to claim success. Real-browser malformed XML and stale-image error regressions enforce this. (2026-10-12, native checkout live qualification.)

- **Programmatic mode changes need the same formatting as manual selection.** Update inline selector width in the shared mode presentation owner, not only change callbacks. Keep empty diagnostic boxes invisible from their first render, while nonempty errors remain readable. Delayed-identity and native/ordinary mode browser regressions enforce both. (2026-10-12, Pay chevron/loading screenshot correction.)

- **Moving an import can reorder module evaluation and expose a cycle.** component-base → tx-pretty-args → permissions-component → component-base worked only because app.js happened to import the widget first; moving the widget map into a lazy module made `PERMISSION_IDS` undefined at startup. Unit tests run each module graph differently and passed. Keep shared data in import-free modules, and run the browser suite after every change to import structure; `lazy-chunks.spec.js` boots the real bundle from a gateway path. (2026-10-20, load-size split.)

- **Use explicit absolute plan destinations in shared workspaces.** Before writing a task plan, set the isolated checkout as cwd and name its absolute destination. A plan checker may need root cwd; that does not move the plan's owning file. Never overwrite another task's root plan while preparing a local append. (2026-10-24, delegated convergence work.)

- **A historical queue row is a new authorization when it is signed or executed again.** Enforce shop economics in the shared decoded Safe signing/execution/funding owners as well as draft compilers. Reuse the same predicate through supported wrappers, retain original bytes and leave submitted receipt/history reconciliation unguarded. Actual queued-call tests must exercise the real Safe module. (2026-10-24, Astra generic Safe queue finding.)

- **Audit the branch that ships, not the shared checkout.** A copy audit was run against the shared `webclients/juicescan` checkout, 129 commits behind `origin/main`: its line numbers were wrong and a third of its findings were already fixed (Learn had become a mirror of juicebox.money's guide). Point every audit or review brief at a worktree on `origin/main` and state the commit in the brief. Before editing mirrored copy, check the mirror's source first: `src/learn-sections.js` is owned by juicebox.money `src/lib/learn-guide.ts`, and `hook-metadata.js` and `defifa.js` strings by the SDK's recorded vectors. (2026-11-13, copy audit.)

- **Display minimums and conversions from the selected quote.** A token guarantee uses the exact floor submitted for signing, truncated for compact display. A registry may forward to a custom terminal, or a router may pass an asset through. Show the conversion hint only with evidence from the selected route. The mounted payment tests and recorded quote scenarios cover these distinctions.

- **Identify proposed shop items before Add.** Use the suggestion’s chain and collection when resolving each thumbnail. Keep quantity and name visible when artwork is missing, and keep the action independent of media availability. Size and border the shared checkout frame so artwork and fallbacks occupy the same space before and after Add.

- **Recheck the terms of each suggested item on an individual Add.** Two discounts can change a row's cost while leaving the bundle total identical. The stale-row test covers this case. Keep the selected cart's remainder distinct from the amount left if all remaining items are added.

- **Show tier unit prices from the cart's own collection.** Use the shop's applicable discount and currency before multiplying by quantity or applying credits. Preserve a verified price of zero and omit the price line when the tier or its currency is unavailable.

- **Compute earned shop credits from the actual payment and selected basket.** Existing credits lower the amount due at checkout. The net credit receipt uses the full fresh funds delivered minus full selected item costs, and requires evidence that the selected terminal will call the shop hook.

- **Keep the payer’s entered amount separate from a cart-generated amount.** Cart edits consume the entered budget and leave other affordable items available. Revalidate the selected basket’s terms before accepting an Add or reviewing a payment, and retain the displayed rows and artwork while that check runs.

- **Keep checkout actions close to the selection they change.** Each suggestion has its own Add. Select items from inventory into the shared pay card and verify the mobile layout after removing duplicate controls.

- **Bind confirmed project outcomes to the executed payment.** A terminal’s Pay event can precede buyback issuance, and a partial router fill can refund the input. Use matching receipt events for amounts, items and credits. Preserve the current cart when a previous payment is recovered.

- **Keep a copied project audit bound to the deployment the supporter opened.** Use the verified numeric chain-local route and preserve the Juicescan deployment path. A mutable handle, a home-chain ID on a sibling chain, or unrelated URL parameters can send an auditor to the wrong context. Exercise the signed-out header on a gateway path with distinct local IDs.

- **Share the verified deployment through a crawler-readable project page.** A static IPFS fragment works in a browser but never reaches a link crawler. Copy the resolved numeric chain and local project ID into the stable Center inspect route, keep wallet links separate, and verify the HTML and actual PNG from the URL that users will paste.

- **Say "items", never "NFT" or "721 hook", in what a payer reads.** The pay review names purchases as `1 Name` (no ×), matching juicebox.money and revnet.money. Contract terms stay in raw data only. (2026-12-07, user correction.)

- Preserve app-specific payment artwork scope. The legacy orange yo-yo belongs to Juicebox Money. Apply shared receipt actions to Juicescan independently of that branding.

- Match cross-client receipt feedback in the product and the preview. Use the local brand mark, use the same intrinsically sized purchase art and centered caption in the receipt and payment share sheet, group footer actions at the right, and keep “More options” usable without native share.

- Match the actual outer rectangles and label centers of primary and secondary share actions. Measure anchors and buttons at 320px as well as desktop, with right alignment preserved after wrapping.

- Frame each purchased image with a compact, warm rectangular border directly on the image element, with the caption outside. Present all confirmed items in the same keyboard-accessible horizontal row on the receipt and share sheet, and exercise both the first and last item on a narrow screen.

- A pre-sign reviewer can ask the signer what they meant to do. Determine execution routes, contracts and signed fields from verifiable evidence, and label missing evidence. Phrase interview questions in the signer’s own terms without supplying possible answers from the transaction.

- The payment review, including item checkout, should show what the payer sends and receives. Fee-return estimates and their alternate submit buttons belong to fee-bearing administrative or redemption actions.

- Name the price-based voting rule from the matched AddTier creation flag. A custom count can equal price or zero, and an unknown count must stay unknown.

- Use the user’s exact “Same as price” wording when tier voting units inherit their price.

- When an entered payment could earn shop credit or buy suggested items, put the verified alternatives together above those items. Preserve the individual messages when only one is supported. Verify both orders of arrival and recalculate the choice after the cart or amount changes.

- For combined shop credit and suggested items, show the exact requested wording ending “in shop credits you could put toward these:” for every offered quantity.

- Protect the full beneficiary issuance in the submitted minimum for ordinary and NFT-only purchases. Display the same amount in checkout and review, and offer slippage adjustments only on a verified buyback quote. Replay the SOS purchase as a regression.

- Check token output visibility against the signed minimum as well as the preliminary quote, including a zero preview followed by a positive executable route.

- Bind each Relayr progress row to its submitted request UUID. Confirm a destination from its own chain receipt and canonical block, and exercise a later destination reporting before the first. A Safe batch may include several internal actions in one outer transaction. Verify and count that outer request once.

- An optional fee-return simulation can supply meaningful estimates to a payout review. Keep the ordinary action and agreement usable while the provider is silent. Retire wallet instructions once their sequence is complete.
- In aggregate payout activity, the terminal caller or transaction sender initiated the distribution. Only a split-level record can identify a destination for allocated funds.

- Verify cash-out rules for the chain and holder. A 100% treasury cash-out tax can explain a failed estimate only after accounting for the active hook, including registered bridge holders and independently configured cash-out delegates.

- When displaying or editing a project permission, first resolve the project NFT owner on that deployment. Include only that account’s project and wildcard grants. Keep peers separate across ownership transfers and report read failures as unknown.

- Keep selected NFTs next to the verified token return, before any remaining-credit Add choices. Show “and” only for an available, positive token quote and a ready selection. Measure desktop activity against the active tab’s contents so a tall tab can both grow and shrink the history.

- Show reserved-recipient editing only when the displayed ruleset reserves tokens. A positive rate with no recipients still needs a way to add its first recipient. Test both the Rulesets view and its Owner shortcut.

- A chain name drawn beside a treasury action must be the chain used for that action's project ID, accounting token, rules, recipients and authority. Verify a sibling with a different project ID and owner.

- Keep a little space between the chain heading, limit and payout table. Check the rendered gaps on a narrow screen as well as desktop.
