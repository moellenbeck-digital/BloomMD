# Obsidian Plugin Instructions

The canonical source is `plugins/obsidian` in `moellenbeck-digital/BloomMD`. The public repository
`moellenbeck-digital/bloommd-obsidian` is a read-only release mirror.

Use `@bloommd/core/obsidian-markdown` (the narrow entry that keeps `main.js` in budget) for shared Markdown/structure behavior and keep Obsidian-specific
Vault/View/settings/UI code in the plugin. The plugin is licensed under ELv2 from its next release (published versions through `0.8.2` stay MIT, text in `LICENSE-MIT-legacy`); use the
mirror sync/check scripts and `MIRROR.json` for the version, Git-SHA, and Core-hash contract.

See [AGENTS.md](AGENTS.md) and [RELEASE.md](RELEASE.md) for the complete workflow.
