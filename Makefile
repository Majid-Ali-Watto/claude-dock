# Claude Dock: GNOME Shell extension. Run `make help` for targets.
UUID        := claude-dock@learning.local
SRC         := src
BUILD       := build
INSTALL_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

.PHONY: help deps schemas install install-pack uninstall enable disable reload pack test prefs logs docs-media clean

help: ## List targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

deps: ## Check what the extension needs (Claude Code, git, gh, …) and offer to install what is missing
	tools/setup.sh

schemas: ## Compile the settings schema
	glib-compile-schemas $(SRC)/schemas

install: deps schemas ## Link src/ into ~/.local/share/gnome-shell/extensions (log out and in to load changes)
	@mkdir -p $(dir $(INSTALL_DIR))
	@if [ -e $(INSTALL_DIR) ] && [ ! -L $(INSTALL_DIR) ]; then \
		echo "$(INSTALL_DIR) is a real folder, not a link; move it away first" >&2; exit 1; fi
	@# The link is rebuilt from the folder make runs in, so it follows the project wherever it was moved.
	@if [ -L $(INSTALL_DIR) ] && [ "$$(readlink $(INSTALL_DIR))" != "$(CURDIR)/$(SRC)" ]; then \
		echo "Install link pointed to $$(readlink $(INSTALL_DIR)) ($$([ -e $(INSTALL_DIR) ] && echo exists || echo missing)); repointing it here"; fi
	ln -sfn $(CURDIR)/$(SRC) $(INSTALL_DIR)
	@echo "Linked $(INSTALL_DIR) -> $(CURDIR)/$(SRC). If you move this folder, run 'make install' again (or use 'make install-pack' for a copy that doesn't depend on it)."

install-pack: deps pack ## Install a copy of the packed zip (for daily use: later edits to src/ don't reach the Shell)
	@if [ -L $(INSTALL_DIR) ]; then rm $(INSTALL_DIR); fi
	gnome-extensions install --force $(BUILD)/$(UUID).shell-extension.zip

uninstall: ## Remove the link or installed copy
	rm -rf $(INSTALL_DIR)

enable: ## Enable the extension
	gnome-extensions enable $(UUID)

disable: ## Disable the extension
	gnome-extensions disable $(UUID)

reload: schemas ## Load the changed code into the running Shell (no logout); the extension must be enabled
	gsettings --schemadir $(SRC)/schemas set org.gnome.shell.extensions.claude-dock reload-request $$(date +%s)

pack: schemas ## Build a zip for extensions.gnome.org or another machine
	@mkdir -p $(BUILD)
	gnome-extensions pack $(SRC) --force --out-dir=$(BUILD) \
		--extra-source=lib --extra-source=helpers --extra-source=icons --extra-source=styles \
		--extra-source=stylesheet-dark.css --extra-source=stylesheet-light.css

test: ## Run the unit tests (no GNOME Shell needed)
	gjs -m tests/run.js

prefs: ## Open the settings window
	gnome-extensions prefs $(UUID)

logs: ## Follow GNOME Shell's log
	journalctl -f -o cat /usr/bin/gnome-shell

docs-media: schemas ## Regenerate docs/images (screenshots, demo GIF) in a headless nested Shell
	tools/make-docs-media.sh

clean: ## Remove build output
	rm -rf $(BUILD) $(SRC)/schemas/gschemas.compiled
