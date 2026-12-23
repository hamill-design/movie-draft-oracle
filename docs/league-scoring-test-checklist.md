# League scoring: launch test checklist

Written 2026-12-22. The database is already live. The website and phone app screens are built but **not committed or pushed**, so nothing has changed for players.

## Before you start

**1. One paste (about a minute).** Run this, then paste into the Supabase SQL Editor and press Run:

```bash
pbcopy < supabase/migrations/20261222100000_league_scoring_views_state.sql
```

You should see "Success. No rows returned". Without it the screens still work, but a league draft too old to be scored would say "1 scoring" forever.

**2. Where to look**

- **Website:** `http://localhost:8080` on your Mac (your real data; sign in yourself). It runs while the Claude session that built this is open. After a push, the test site (Staging) shows the same thing.
- **Phone:** the iPhone simulator, in the Movie Drafter app. Sign in yourself.

## A. Standings (open a league with finished drafts)

- [ ] Each player has a number like `+2.3` or `−4.1`, with "3 drafts · 1 win" under the name. Nothing says "pts".
- [ ] Anyone with fewer than 20 counted movies says **Provisional** and sits below the others, even with a bigger number.
- [ ] A member with no counted draft shows a dash and "No scored drafts yet".
- [ ] Switching season / All time changes the numbers.
- [ ] Website only: the All time view and a season view both look right.

## B. One finished draft against its Final Scores page (the important one)

Pick a recent league draft. Open its Final Scores page in another tab.

- [ ] The place on the league card matches the order on the page.
- [ ] Whoever won on the page has the highest number.
- [ ] The gap between two players' numbers equals the gap between their final scores. Example: page scores 82.2 and 80.9, so the numbers differ by 1.3.
- [ ] Someone with only one counted draft in that league has a standing equal to that draft's number.

## C. Chart

- [ ] Zero is par. Each line starts at the player's first counted draft.
- [ ] Website: hover a draft. Phone: tap a draft. You see each player's standing and what they scored "here", or "sat out".

## D. A new draft from start to finish

Use a private test league and a short draft (bots are fine).

- [ ] Right after it finishes, its card says **Scoring** and your standings row says "1 scoring".
- [ ] Open its Final Scores page, give it a few minutes and refresh the league: the label is gone, the place and number are there, and the standing has moved.
- [ ] If you allow public voting: the card says **Voting open** until voting closes (up to 7 days).

## E. The public league list (`/league`)

- [ ] Signed in, a league you run or belong to shows just an arrow.
- [ ] Any other league says **Learn more**. Clicking it opens that league, where the **Request to Join** button is.

## F. Privacy

- [ ] Signed out, open a public league: you see standings with public names or "Member", never an email address.
- [ ] Signed out, a private league's address shows nothing about its members.

## G. Explanations

- [ ] Website `/league`: the scoring text and the example table read right.
- [ ] Phone: Leagues → More Info says the same thing.

## H. Nothing else should have changed

- [ ] Final Scores pages, profile and drafting work as before.

## I. Public league message board (added 2026-12-23)

First paste `supabase/migrations/20261223100000_public_league_chat.sql` into the Supabase SQL Editor and press Run. It should show "Public league message board is on".

- [ ] As a member of a public league you see a **Messages** tab, and can post and reply.
- [ ] Signed out, or signed in but not a member: no Messages tab, no messages.
- [ ] Someone else's message has a flag. Reporting it shows "Report sent", and it appears on your admin reports page with the message text.
- [ ] On that report, **Dismiss** keeps the message; **Warn** or **Ban** removes it.
- [ ] A private league's message board works as before.

## Not part of this launch

- Public leaderboards (planned later).
- A "you moved up 2 places" message. No screen had one before.
- Phone app changes reach players only with a new app release.

## Going live (after your testing, and only when you say)

The live site is 47 changes behind the test site, and the new scoring sits on top of the public-leagues version of the league page.

**Recommended: release public play, public leagues and scoring together.** Scoring is already built for that page, so nothing has to be built twice. Still open before that, as of my last notes:

- [ ] The email-privacy lockdown, so nobody can read other people's profiles (`supabase/migrations/20261123150000_profiles_read_own_row_only.sql`, not run yet).
- [ ] The join-request test with a second account (steps 3 to 8 in [public-leagues-plan.md](public-leagues-plan.md)).

**The other choice: scoring alone, sooner.** I would rework it to fit today's live league page. It is extra work that gets replaced later.

The old F1 points stay in the database until the live site and the phone app have both stopped using them.
