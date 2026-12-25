---
title: The Git history reveals Kevin's private details
where: README.md
source: a check before pushing `main` to the repo while it was public
date: 2026-12-24
confidence: 95
revisit-when: before the repo is made public again, or before anyone else gets access to it
---
# The Git history reveals Kevin's private details

The GitHub repo was public from 2026-09-30 until Kevin made it private on 2026-12-24. Its files and history hold details he
doesn't want published. Severity: high if the repo is ever public again; low while it is private. A search of every commit
found:

- his personal email address, as the author and committer of every commit;
- his first name, throughout the docs, the plan and the interface's default name;
- paths on his PC, with his Windows and Linux user names;
- the names of his private repos;
- many ids in UUID form. Some may be real session ids from recorded runs; nobody has checked.

No key or token turned up, but the search looked only for common forms.

Making the repo private doesn't undo what was published. GitHub counted clones by 17 different sources in the two weeks before.
Some may be automated or Kevin's own.

## Why it waits

Kevin, 2026-12-24: make the repo private now, and rewrite the history later.

Suggested fix, in this order:

1. Clean the current files, and decide which of these details are allowed to stay.
2. Rewrite every branch and tag with `git filter-repo`: a noreply address through `--mailmap`, and the text through
   `--replace-text`. Work on a fresh clone, and keep an untouched private backup.
3. Fix what a rewrite breaks. Every commit id changes, and the changelog, the plan and the review records cite ids. Open
   worktrees and branches have to be recreated.
4. Push the result to a new GitHub repo instead of over this one. GitHub can keep serving old commits by their id after a
   forced push.
5. Set the noreply address for new commits before any of this, or the address comes back.
