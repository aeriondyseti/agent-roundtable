---
title: Remove the agy probe folder from agy's trusted workspaces
---
# Remove the agy probe folder from agy's trusted workspaces

Kevin's act: 008.01's first probe run trusted `X:\tmp\agy-008-scratch` in agy, which added it to `trustedWorkspaces`
in agy's own settings (`~/.gemini/antigravity-cli/settings.json`). The folder is deleted; its entry is not, because
the room and its agents never edit a harness's config (invariant 8). Remove it in agy (its settings or `/config`).

Done when `X:\tmp\agy-008-scratch` no longer appears in agy's `trustedWorkspaces`.
