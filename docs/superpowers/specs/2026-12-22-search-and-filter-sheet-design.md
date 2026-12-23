# Search and filter sheet for Saucepan and cardex

Status: draft for approval. The design was settled with a clickable prototype
(https://claude.ai/artifact/8HxZZBaht6Yj1VTzrFVgB7, two screens: Saucepan and cardex), which the
user tested on their phone and approved ("I love it", "no complaints"). Where this document and the
prototype differ, this document wins.

## Why

The first saved-searches release works, but searching on a phone is awkward:
- filter panels and dropdowns have no way to close except tapping a card or the top bar;
- every filter takes extra taps;
- saved searches can only be deleted once made;
- the Saucepan and cardex panels expose a fraction of what the sites themselves offer.

The user wants each source's filters to match that site's own filters as closely as the site's API
allows, in one place that is easy to close.

## Goals

1. One filter sheet per source (Saucepan, cardex) holding search, sort, every filter and the saved
   searches. Closing it takes one gesture: ✕, a tap on the dimmed area, a drag down on the handle,
   **Show N results**, or Android's back button.
2. Above the results, a strip of chips for each filter that is set, each with its own ✕ to remove
   just that filter. "Clear all" shows when two or more real filters are set. When nothing is set,
   one quiet line describes the default ("New (Unfiltered) · open definitions", "Newest added · all cards").
3. Saved searches as a row of chips above the strip.
   - Tap one to run it; it highlights.
   - Tap the highlighted one again to turn it off and go back to the default search.
   - Once its filters have been changed, it shows "· edited" with **Update**, and tapping it re-runs
     the saved version instead of turning it off.
   - Reset turns it off.
   - Long-press (or the ⋯ on its row in the sheet) gives Run, Update with current filters, Rename,
     Duplicate, and Delete with Undo.
   - "Save this search…" names a new one; reusing a name offers to replace.
4. Saucepan: every sort and filter Saucepan's own site offers (below).
5. cardex: every option cardex's search page offers (below). This includes the + / or / − tag
   picker with "Any of" groups, the author picker, and include *and* exclude site lists.
6. No badges on cards (the Custom OK and Locked badges go). "Custom providers allowed" stays as a filter.

## Non-goals

- Other sources (Chub, JanitorAI, etc.) keep their current panels. Bringing them onto the sheet is
  later work, one source at a time.
- CL's source dropdown (switching between Saucepan, cardex, Chub…) does not change. The prototype's
  "‹ Saucepan / cardex ›" button exists only to move between the two prototype screens.
- Bookmarks without downloading: a separate design.
- No change to how cards are opened, imported or captured.

## Anti-goals (a failure even if it works)

- A filter shown in the sheet that the source's API silently ignores. Every option ships only once a
  live request shows the API applied it (the response echoes it, or the results change).
- Results hidden without saying so. cardex hides short and coverless cards by default; CL must show
  that as removable "(default)" chips, never as invisible behaviour.
- A sheet that needs a tap outside or a second button to get out of.
- Content removed by CL on its own judgement. Excluding content is the user's choice only, through filters.

## Approaches considered

- **A. One shared sheet module driven by a per-source description (chosen).**
  - A new `filter-sheet` module renders a bottom sheet from a list of sections: search, segmented
    choice, select, switch list, chip toggles, tri-state list, tag picker, author picker and date range.
  - It also renders the chip strip and the saved row.
  - Each source supplies its sections, its state shape, its defaults, a "state → request" function
    and a "state → chips" function.
  - Saucepan and cardex share closing, chips, saved searches and the phone/desktop layout, and the
    next source can be added without copying UI code.
  - Cost: a bigger first step than restyling.
- **B. Each source builds its own sheet by hand.** Fastest for two sources, but closing, chips and
  saved searches would be written twice, and drift.
- **C. Restyle the existing dropdowns and add close buttons.** Least work, but it can't hold
  Saucepan's and cardex's full option sets on a phone, and doesn't fix the tap count.

The user handed the how to Claude ("Latter", "I agree with your pick" earlier in the work); A is
Claude's call.

## Layout

**Phone** (`html.cl-mobile`), Online tab, when the active source is Saucepan or cardex:
- top: CL's existing source dropdown (unchanged), then the saved-search chip row with "+ Save" at
  its end, then the active-filter strip, then the result count;
- the result grid;
- a floating search pill above the bottom tab bar: the current query or "Search <source>", plus
  "Filters · N" where N counts real (non-default) filters. Tapping either opens the sheet.

**Sheet:** a grab handle, then "Search & filters", Reset and ✕. The body scrolls. A sticky footer
holds **Show N results**: the live total where the source can give one (cardex `/search/count`),
otherwise "Show results". Changes apply when the sheet closes by any route, not only through the
footer button.

**Desktop / wider screens** (my call): the same sheet content opens as a right-hand side panel
(about 420px) with the same header and footer, replacing today's Filters dropdown for these two
sources. The chip strip and saved row sit above the grid, as on phones. The search box stays in the
toolbar.

## Saucepan

Sort (15, as the site lists them; the default is **New (Unfiltered)**, my call, since the user
wanted the unfiltered list):

| Label | `order_by` | `asc` |
|---|---|---|
| Trending | trending | false |
| Most popular / Least popular | popularity | false / true |
| New (filtered) | created | false |
| New (Unfiltered) | created_unfiltered | false |
| Oldest first | created | true |
| Recently updated / Least recently updated | updated | false / true |
| Name A–Z / Z–A | name | true / false |
| Most portraits / lorebooks / collections / scenarios | portrait_count / lorebook_count / group_count / scenario_count | false |
| Random | random | false |

A help line under the select explains the two News: filtered New hides low-effort bots; Unfiltered shows everything.

Filters and the request fields they set (field names come from Saucepan's site code; each is
confirmed live before it ships, see Verification):
- Posted: Any time, past day / week / 2 weeks / month / 3 months / 6 months / year, Custom range → `posted_at_from` / `posted_at_to`.
- Content:
  - Content warnings: on by default, showing everything. Off hides Saucepan's own content-warning
    tags, the list today's "Hide extreme content" uses.
  - Spicy (`sus`): starts as CL's current NSFW toggle is set, and is remembered like it.
  - Extra spicy: Show / Hide / Only (`extra_spicy` null / false / true).
- Must have (chip toggles):
  - Multi-portrait → `min_portrait_count: 1`
  - Collections → `min_group_count: 1`
  - Lorebooks → `min_lorebook_count: 1`
  - Playbooks → `has_playbook`
  - Music → `has_music`
  - Scenarios → `min_scenario_count: 2`
  - Open definition → `open_definition_only`, on by default
- Group chats: Any policy, Any pairing, Same creator, Same collection → `group_chat_filter`.
- Creators: All, Followed, Not followed → `creator_follow_filter`. Needs a signed-in Saucepan session;
  hidden when CL has none.
- Tags: the same + / or / − picker as cardex (user's choice, 2026-12-22).
  - Sent as Saucepan's own site sends them: `cnf_tags`, groups of tags where a card must match one
    tag from each group. A + tag is a group of one, and an "Any of" group is one group.
  - − tags go in `excluded_tags`.
  - Rows come from Saucepan's full tag list, taken from its site code, plus tags seen in results.
    Saucepan gives no counts, so rows show none.
- Fandoms: tri-state rows (include → exclude → off), and a "Match all included" switch →
  `fandom_tags` / `excluded_fandom_tags` / `match_all_fandom_tags`.
- Character Library: Hide owned, Hide possible matches, Custom providers allowed. These keep their
  "stay as you leave them" behaviour from the first release.

The existing "Hide extreme content" and "Show locked definitions" map onto Content warnings and
Open definition. The sheet keeps no separate copies of them.

## cardex

All of these were confirmed against the live API on 2026-12-22. Each was sent alone, and the API
echoed it back in `query`. Unknown parameters are ignored silently, which is why each one is checked.

| Sheet | API |
|---|---|
| Text / Semantic | `mode=semantic` (default text). Semantic ranks by meaning only (sort is ignored) and stops at 10 pages (240 cards); the sheet greys out Sort and Search in and says so. |
| Search in: Name; Tagline and description; Character definition; Lorebook, creator and tags | `fields=name,description,character,lorebook` (sent only when some, not all, are on; text mode only) |
| Sort + direction | `sort`: relevance, newest, oldest, created_desc, created_asc, popular, name, name_desc, tokens_asc, tokens_desc (relevance only with words) |
| Tags: + must have | `tags` |
| Tags: − must not | `not_tags` |
| Tags: or (Any of groups) | `any_tags=a\|b,c\|d`; at most 20 tags in all |
| Author: By any of / Not by any of | `author` (one) or `any_author` (several) / `not_author`. Values are `source/handle`. The API refuses to combine them, so the sheet keeps one list and a switch for what it means; switching keeps the list. At most 20. |
| Sources: Include / Exclude | `source` and `not_source` (both accepted in one search) |
| Chub verified / Chub recommended | `chub_verified`, `chub_recommended`; only when Chub is the only included source |
| Kind | `kind`: both, character, character_lorebook, lorebook |
| NSFW | `nsfw`: include, exclude, only |
| Min / max tokens | `min_tokens`, `max_tokens` |
| Added / Created | `added_after`/`added_before`, `created_after`/`created_before` as YYYY-MM-DD; presets (past day/week/month/year) become dates; plus Custom range |
| Hide forks | `exclude_forks=true` |
| Only cards with a cover | on by default on cardex's side; off sends `has_cover=false` |
| Deleted from all sources / from a source | `deleted_from_source=true` / `deleted_from_any_source=true` |

cardex's own defaults: the API hides cards under 300 tokens and cards without a cover unless told
otherwise. This was checked: the shortest characters came back at exactly 300 tokens, and at 0 once
`min_tokens=0` was sent. CL today never turns these off, so it cannot show those cards. The strip
shows them as grey "(default)" chips. Removing one sends `min_tokens=0` or `has_cover=false`.

Lookups:
- **Tags:** `/api/v1/tags?q=…&limit=50` (limit at most 50) returns label, `card_count`, and alias
  matches (`via_alias`, `matched_label`, shown as "typed → tag"). `next` plus `cursor=` gives more
  matches. With no `q` the list is all 39,674 tags, 200 a page, most used first. A tag typed exactly
  is accepted even if never listed. In the picker:
  - each row has + / or / −;
  - "or" opens "or with…", listing the existing groups and the included tags;
  - a group left with one tag becomes a plain must-have;
  - typing `-tag` then Enter excludes.
- **Authors:** `/api/v1/search/authors?q=…&limit=50&cursor=` returns source, handle,
  `display_name` and `card_count`. Rows show name, site badge and count, most cards first.
- **Count:** `/api/v1/search/count?<same params>` gives `{total, capped, cap}` for the footer
  ("100,000+" when capped).

## Saved searches and stored state

- Same storage as the first release (`browseSaved[providerId]`, ids `saucepan` and `cardexzip`). The
  sticky Character Library switches are unchanged.
- Saucepan's state gains the new fields, all optional. Old values `saucepan_new` / `trending` /
  `popular` read as created / trending / popularity. Old `hideExtreme` and `showLocked` map as above.
- cardex's state becomes:
  `{q, mode, fields, sort, tags, anyTags, notTags, authors, authorMode, source, notSource, chubVerified, chubRecommended, nsfw, kind, minTokens, maxTokens, added, created, excludeForks, hasCover, deletedAll, deletedSome}`.
  An old saved search's single `author` string becomes a one-item list in By mode. Unknown or
  unusable values are dropped, and the user is told which, once.
- **Show results** and every chip ✕ run the search at once; changes inside the sheet run when the
  sheet closes.

## Verification

1. Before building Saucepan's new filters, send each one alone to Saucepan's search with CL's current
   session, and record whether results change. Anything Saucepan ignores is left out of the sheet, and
   the user is told which.
2. Node tests, per source:
   - state normalising and migration;
   - state → request (exact parameters);
   - state → chips;
   - the tag-group rules;
   - the author-mode rules;
   - saved-search run / off / edited / update.
3. Phone-size browser check through the existing e2e harness (`/home/claude/e2e`): open and close the
   sheet by every route, build a tag group, exclude a source, and run, edit, update and turn off a
   saved search, on both sources.
4. cl-helper only changes if Saucepan needs a new route. If it does, its version is bumped.

## Left to the builder

- Module and file names. Whether the sheet is plain DOM or reuses CL's existing modal helpers.
- Exact styling, within CL's existing theme variables.
- Debounce timing for lookups and the live count.
- How the desktop side panel animates.
