# Setting up Overlap

Everything here happens on a web page. You never open a terminal.

If you set up Offcuts, most of this will feel familiar, because it is the
same shape: GitHub hosts the files, Supabase holds the data. The new parts
are the group invites and one edge function that turns what people type into
something comparable. Budget about forty minutes.

---

## The pieces, so the steps make sense

**GitHub** stores the files and puts them on the internet.

**Supabase** holds the people, the groups, and what everyone has said. It also
sends the sign-in emails and runs the one function that does the matching.

**Claude and Supabase's built-in embedding model** do the language work, behind
that function. Claude reads what someone typed and pulls out short concepts
("felines" becomes "cats") with a one-line description of each. The embedding
model, which runs inside Supabase and needs no key, turns that into a vector,
which is how "cats" and "felines" end up recognised as close. Only Claude sees
the text of an entry, and only the entry being processed.

---

## 1 · Put the files on GitHub

[github.com/new](https://github.com/new). Name it whatever you like and set it
to **Public** (GitHub only hosts sites from public repos on the free plan).
Nothing secret ends up in these files: the database key is designed to be
public, and the API key for Claude lives inside Supabase, never in
the repo.

Drag in everything from inside the `overlap` folder, so that `index.html` sits
at the top level of the repo.

## 2 · Create a new Supabase project

Use a **new project**, not Offcuts' one. The free plan allows two active
projects, and keeping the two apps apart means one can never see the other's
data.

[supabase.com/dashboard](https://supabase.com/dashboard) → **New project**.
Name it "overlap", generate a database password and save it, pick the nearest
region, Free plan. It takes a couple of minutes.

## 3 · Build the tables

Left sidebar → **SQL Editor** → **New query**. Open `db/schema.sql`, copy all of
it, paste, **Run**. It should say "Success".

That one paste creates the tables, the privacy rules, the group functions and
the matching functions. It also switches on `pgvector`. If it complains about
the `vector` extension, go to **Database → Extensions**, search "vector",
switch it on, and run the file again. It is safe to run twice.

## 4 · Connect the app to the database

**Project Settings → API**. Copy the project URL and the `anon` `public` key.
In GitHub, open `config.js`, click the pencil, paste them between the quotes,
commit.

## 5 · Tell Supabase where your site lives

Sign-in emails send people back to your site, and Supabase will only do that
for addresses it knows. **Authentication → URL Configuration**:

- **Site URL**: your site's address, for example `https://yourname.github.io/overlap/`
- **Redirect URLs** → Add: `https://yourname.github.io/overlap/**`

The `/**` matters. Skip this and sign-in fails with no useful message.

## 5b · Send the emails through Gmail

**Do this before you test sign-in.** Supabase's built-in mailer only delivers to
members of your Supabase organisation, so your friends would never get a link.

You already did this for Offcuts, and the same Google app password works here,
but **SMTP settings belong to each Supabase project**, so you have to enter them
again on this one. Offcuts' SETUP.md, step 7b, has the full walkthrough and the
troubleshooting list. The short version, at **Project Settings → Authentication
→ SMTP Settings**:

| Field | Value |
|---|---|
| Host | `smtp.gmail.com` |
| Port | **587** (not 465) |
| Username | your full Gmail address |
| Password | the 16-character app password |
| Sender email | the same Gmail address |

Then raise the emails-per-hour limit from 2 to something like 30. A group of
friends all signing up in one evening will hit 2 immediately.

## 6 · Deploy the matching function

You need one API key first:

- **Claude**: [console.anthropic.com](https://console.anthropic.com) → API keys.
  Add a few dollars of credit under Billing, or every call fails with a 400.

Then in Supabase: **Edge Functions → Deploy a new function**. Name it exactly
`ingest`. Paste in the contents of `functions/ingest/index.ts`. Deploy.

**Project Settings → Edge Functions → Secrets**, add `ANTHROPIC_API_KEY`.

**Set a monthly spend limit on your Anthropic account** while you are in there. Each
entry costs a fraction of a cent, but this app lets anyone with the link sign
up, and a limit is what makes that safe. See the note at the bottom.

## 7 · Switch the site on

GitHub: repo → **Settings → Pages** → **Deploy from a branch**, `main`,
`/ (root)`. Save. A minute later your site is live at the address you used in
step 5.

## 8 · Try it, then invite people

1. Open the site, enter your email, tap the link in your inbox.
2. **Start a group**. You land inside it with an invite code ready.
3. Tap **You**, write a few things, and watch each one come back as the short
   concept your friends will see.
4. **Share link** sends friends a URL that signs them in and drops them straight
   into the group.
5. On a phone, **Share → Add to Home Screen** so it opens like an app.

---

# Optional

## Stop the database going to sleep

Supabase pauses free projects after about a week with no activity. Repo →
**Settings → Secrets and variables → Actions** → add `SUPABASE_URL` and
`SUPABASE_ANON_KEY` (the same two values as `config.js`). Then **Actions →
Keep Supabase awake → Run workflow** once. It should print `Supabase replied 200`.

GitHub switches off scheduled jobs after 60 days without a commit, and emails you
a link to turn it back on.

---

# Tuning, which you will want to do

Three things decide whether the results feel right, and all three are rows in
a table, not code. Open **Table Editor** and change them while you watch real
results.

**`app_settings` → `match_threshold`** (starts at 0.86, measured against the
embedding model on a dozen test pairs). The similarity two
concepts need before they count as "the same thing". Too low and unrelated
things match; too high and "cats" never meets "felines". Related neighbours such as cats and dogs score high
enough to match at any threshold that also catches real synonyms; that is a limit of a
small model, not a bug. Try real pairs and adjust.

**`stance_weights`**. What each combination is worth. Shared likes are +1, a
shared dealbreaker is +2, a like against a dealbreaker is −2. Change the
numbers and every score updates.

**`categories`**. The prompts people see. Reword them whenever.

After a change, reload the group page. Scores are computed live.

---

# When something goes wrong

**Sign-in link never arrives.** Step 5b. Almost always the SMTP port or the
sender address.

**The sign-in link logs you straight back out.** Step 5. Check Site URL and
Redirect URLs.

**An entry says "Couldn't process that".** Open **Edge Functions → ingest →
Logs**. A 401 from Anthropic is a bad or missing key; a 400 is often a
missing credit balance; a 429 is a spend limit or rate limit.

**Entries stay on "Working out what to share".** The function isn't deployed
under the exact name `ingest`, or it crashed. Check its logs, then tap
**Try again** on the entry.

**Two obvious synonyms don't match.** Lower `match_threshold` a little. Then
check the pair didn't land in different categories; matching only happens
within one.

**You changed a file and the site looks the same.** The app caches itself so it
works offline. Bump `SHELL_V` in `sw.js` (`shell-v1` to `shell-v2`) and commit.

---

# Things to know

**Sign-up is open.** Anyone who finds the URL can sign in and make a group.
They can't see your group without its code, but they can use your API keys: each
person is capped at 200 stored concepts, and each submission at 8, which keeps
the cost small, and the spend limits in step 6 keep it bounded. If this ever
goes beyond friends, add an allowlist like Offcuts has.

**Friends see concepts, never your words.** What you type is stored in a table
only you can read. What others see is the short concept pulled out of it. That
protects the exact wording, not the idea itself: if you type something very
specific, the concept will be specific too. The **You** page shows you exactly
what is shared, under each entry.

**A concept is visible to everyone you share any group with**, not just the group
you typed it in. If that matters, say so and it is a small change to scope it.
