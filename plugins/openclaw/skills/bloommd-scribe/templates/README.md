# Daily automation (template, nothing is created automatically)

`daily-automation.md` is the message of a daily OpenClaw cron job. Fill in the excluded folders first.

Needed before the first run:

1. The BloomMD MCP server (`bloommd-wiki agent mcp --vault <folder>`) in a release that has
   `bloommd_changed_maps`, connected to the agent that runs the job.
2. A key for that agent with **read** rights only (`bloommd-wiki agent setup`), so a scribe cannot write to
   BloomMD even if a map asks it to. The key may read only areas that all readers of
   the target wiki may see anyway: a copy in the wiki no longer follows area rights, and withdrawing a right later
   does not reach it.
3. A tool allow list for the job: `bloommd_changed_maps`, `bloommd_get_map`, `bloommd_get_node`, the wiki tools
   (`wiki_search`, `wiki_get`, `wiki_apply`) and file read/write for the checkpoint. No shell, no messaging.
4. Schedule: once a day, e.g. `0 6 * * *`, isolated session.
