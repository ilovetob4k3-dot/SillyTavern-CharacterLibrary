# Saucepan search filters: live check, 2026-12-22

Each field was sent alone to `POST /api/v1/search` from a signed-in saucepan.ai tab. The request used
the site's own session; the token never left the browser.

Baseline body:
`{text_search:null, excluded_tags:[], fandom_tags:[], excluded_fandom_tags:[], match_all_fandom_tags:false, limit:24, offset:0, sus:true, extra_spicy:null, order_by:"created", asc:false, hide_hidden_content:false, open_definition_only:false}`.

Baseline total: **26,352**.

A field counts as applied when the total changes, or, for sorts, when it is accepted. An unknown sort
returns HTTP 422, so the value list is validated. For these requests the response's `companions`
array came back empty, so the order could not be compared; only the totals could.

| Field | Value | Total | Applied |
|---|---|---|---|
| open_definition_only | true | 5,880 | yes |
| cnf_tags (all) | [["female"],["romance"]] | 2,544 | yes |
| cnf_tags (one) | [["female"]] / [["romance"]] | 12,960 / 5,064 | yes |
| cnf_tags (any) | [["female","romance"]] | 15,480 | yes |
| excluded_tags | ["female"] | 13,392 | yes |
| order_by | created_unfiltered | 32,376 | yes |
| order_by | nope | HTTP 422 | (validation works) |
| order_by + asc | trending, popularity, created, created_unfiltered, updated, portrait_count, lorebook_count, group_count, scenario_count, random, name × asc true/false | all 200 | yes |
| min_portrait_count | 1 | 11,064 | yes |
| min_group_count | 1 | 11,232 | yes |
| min_lorebook_count | 1 | 9,456 | yes |
| min_scenario_count | 2 | 13,944 | yes |
| has_playbook | true | 288 | yes |
| has_music | true | 960 | yes |
| group_chat_filter | any_pairing / same_creator / same_collection | 14,304 / 10,680 / 984 | yes |
| creator_follow_filter | following / not_following | 24 / 26,328 | yes |
| extra_spicy | true / false | 9,528 / 16,848 | yes |
| sus | false | 1,848 | yes |
| posted_at_from | 2026-12-15 | 960 | yes |
| posted_at_to | 2025-01-01 | 24 | yes |

**Result: every filter field in the table changes the total, so those apply.** That is less than "every field in the plan applies" (audit M9):

- **Sorts: not confirmed.** `companions` came back empty in every answer, so no sort was ever seen to reorder results. All they showed was HTTP 200 rather than 422.
- **Fandoms: not checked.** `fandom_tags`, `excluded_fandom_tags` and `match_all_fandom_tags` were not in this check. "Match all fandoms" is new in this release.
- **Totals are rounded.** Every total above is a whole multiple of the request's `limit` (24), so `total_count` looks like pages × limit rather than an exact count. CL's result line therefore reads such a total as "about N", and reads a first page that is not full as the whole result.

To confirm the sorts and fandoms, run one signed-in search per sort and per fandom field, and record the first few companion ids of each.

Note: only `order_by: created` with `asc: false` filters out low-effort bots (26,352 against 32,376).
Every other sort, including created ascending ("Oldest first"), returns all 32,376 cards.

## Tag list

- `modules/providers/saucepan/saucepan-tag-list.js` holds the site's full table, `gi` in its code:
  **727 tags**, each with label, category and parent (243 have a parent).
- CL's built-in `SAUCEPAN_KNOWN_TAGS` had 384, all of them on the site list.
- The site's content-warning list (`tmn`) has **27** tags; CL's `SAUCEPAN_CW_EXTREME_TAGS` had 13, all included. The site's adds: ableism, conversion_therapy_identity_coercion, discrimination, fatphobia, genital_injury_mutilation, homophobia, medical_trauma, raceplay, religious_discrimination, reproductive_coercion, scat, sexism, transphobia, vomiting.
