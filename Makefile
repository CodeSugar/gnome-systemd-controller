UUID      := devstack@gnome-systemd-controller
EXT_DIR   := extension
INSTALL   := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
BUILD     := build

.PHONY: all schemas test live check install-ext uninstall-ext zip nested units status clean

all: schemas

schemas:
	glib-compile-schemas --strict $(EXT_DIR)/schemas

test: schemas
	gjs -m tests/unit.test.js

# Talks to your real systemd user manager; starts/stops stay-awake briefly.
live: schemas
	gjs -m tests/live.js --toggle stay-awake.service

# Syntax check every module (Shell-only imports fail at link time, which is fine).
check:
	@for f in $$(find $(EXT_DIR) -name '*.js'); do \
		out=$$(gjs -m $$f 2>&1 | grep -E 'SyntaxError' ); \
		if [ -n "$$out" ]; then echo "$$f: $$out"; exit 1; fi; \
	done; echo "syntax OK"

# Development install: symlink so edits apply on next shell start.
install-ext: schemas
	mkdir -p $(dir $(INSTALL))
	ln -sfn $(CURDIR)/$(EXT_DIR) $(INSTALL)
	@echo "Linked $(INSTALL)"
	@echo "Wayland: log out and back in (or 'make nested'), then: gnome-extensions enable $(UUID)"

uninstall-ext:
	-gnome-extensions disable $(UUID)
	rm -f $(INSTALL)

zip:
	mkdir -p $(BUILD)
	gnome-extensions pack --force --out-dir=$(BUILD) \
		--extra-source=lib --extra-source=stylesheet.css \
		--schema=schemas/org.gnome.shell.extensions.devstack.gschema.xml \
		$(EXT_DIR)

# Nested GNOME Shell window for testing without logging out (GNOME 49+).
nested: install-ext
	MUTTER_DEBUG_DUMMY_MODE_SPECS=1600x1000 dbus-run-session -- gnome-shell --devkit --wayland

units:
	bin/devstack install

status:
	bin/devstack status

clean:
	rm -rf $(BUILD) $(EXT_DIR)/schemas/gschemas.compiled
