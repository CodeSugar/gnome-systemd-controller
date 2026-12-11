# DevStack for GNOME

**Your whole dev stack, one click away in the GNOME top bar.**

Start, stop, watch and open your local services and Podman containers without typing a single `systemctl` or `podman` command. DevStack is a GNOME Shell extension built on plain systemd units, so there is no extra daemon and no lock-in.

![GNOME 50](https://img.shields.io/badge/GNOME-50-4A86CF?logo=gnome&logoColor=white)
![systemd](https://img.shields.io/badge/systemd-user%20units-30D475)
![Podman Quadlet](https://img.shields.io/badge/Podman-Quadlet-892CA0?logo=podman&logoColor=white)
![License: GPL-2.0-or-later](https://img.shields.io/badge/license-GPL--2.0--or--later-blue)

![DevStack menu](docs/menu.png)

---

## Why DevStack?

A local dev setup is rarely one process. You have a web server, a database, an LLM endpoint, an SSH tunnel, something that keeps the laptop awake during a long build. Knowing what is up usually means switching between `systemctl --user status`, `podman ps` and `journalctl`.

DevStack puts all of it in one menu:

- **See health at a glance.** The green dot means *healthy*, not merely *started*: with Quadlet's `Notify=healthy`, a container turns green only once its health check passes.
- **One click for everything.** Start/stop switch, **Restart**, **Logs**, **Open** in the browser, **Copy URL**, **Start at login**.
- **Profiles.** Flip one switch to bring up a whole stack, for example "Coding" = stay awake + web server.
- **Failure alerts.** When a unit fails you get a notification with **Restart** and **Logs** buttons.
- **Zero overhead.** Fully event-driven over D-Bus: no polling and no `systemctl` subprocesses. CPU and memory are sampled only while the menu is open.
- **No lock-in.** Your services are ordinary systemd units and Quadlet files that you own and keep in git. Remove the extension and they keep working exactly the same.

## Quick start

```sh
git clone https://github.com/CodeSugar/gnome-systemd-controller.git
cd gnome-systemd-controller

bin/devstack install     # link the example units, pull images, daemon-reload
make install-ext         # link the extension into ~/.local/share/gnome-shell/extensions
```

On Wayland, log out and back in, then:

```sh
gnome-extensions enable devstack@gnome-systemd-controller
```

A **DevStack** button now sits in your top bar. Run `bin/devstack doctor` if something looks off.

> No `make`? Install it with `sudo apt install make`, or see [Manual extension install](#manual-extension-install).

## Add your own service in 30 seconds

```sh
# a container: a local LLM server
bin/devstack new container llm --image ghcr.io/ggml-org/llama.cpp:server --port 8080 --category ai

# a plain process: an SSH tunnel to a remote database
bin/devstack new service tunnel --exec "/usr/bin/ssh -N -L 5432:localhost:5432 db" --category net
```

That's it. The unit is written into `units/` (so it is versioned with your repo), installed, and **appears in the menu by itself**: no reload, no restart of GNOME Shell.

## How it works

A unit joins DevStack when its `[Unit]` section carries `X-DevStack-*` keys. systemd ignores keys that start with `X-`, and Quadlet copies `[Unit]` into the service it generates, so the same convention works for plain services and containers.

| Key | Meaning |
| --- | --- |
| `X-DevStack-Name=` | Display name |
| `X-DevStack-Icon=` | Symbolic icon name (falls back to a category icon) |
| `X-DevStack-Category=` | Menu group: `power`, `web`, `ide`, `ai`, `net`, `db`, `other`, or `profile` for targets |
| `X-DevStack-Url=` | Adds a one-click **Open** button, enabled only while the unit is active (healthy) |
| `X-DevStack-Order=` | Sort order inside the group |
| `X-DevStack-Panel=yes` | Shows the unit's icon in the top bar while it runs |

Example Quadlet (`units/quadlet/web.container`):

```ini
[Unit]
Description=DevStack demo web server (Caddy)
X-DevStack-Name=Web (Caddy)
X-DevStack-Icon=network-server-symbolic
X-DevStack-Category=web
X-DevStack-Url=http://localhost:8088

[Container]
Image=docker.io/library/caddy:2-alpine
PublishPort=127.0.0.1:8088:80
HealthCmd=wget -q -O /dev/null http://127.0.0.1:80/
Notify=healthy        # "active" (green) only once the container is healthy
```

Already have units you don't want to tag? Add them under **Settings → Pinned units** and they show up anyway.

## Features

- **Profiles** are systemd targets, for example `devstack-profile-coding.target` with `Wants=stay-awake.service web.service`. Each profile gets an on/off switch at the top of the menu.
- **Start at login** writes the drop-in `~/.config/systemd/user/devstack-autostart.target.d/<unit>.conf`. This also works for Quadlet units, which cannot be `systemctl enable`d.
- **Auto-discovery.** The extension watches `~/.config/systemd/user`, `~/.config/containers/systemd` and the directories their symlinks point into. On a change it runs a debounced `daemon-reload`.
- **Top-bar icons** for selected units while they run (`X-DevStack-Panel=yes`).
- **Live resources**: uptime, memory and CPU per unit while the menu is open.
- **Logs** open `journalctl` in your terminal (Ptyxis, Console or GNOME Terminal, or one you choose).

## Settings

Open them from the menu (**Settings**) or with `gnome-extensions prefs devstack@gnome-systemd-controller`.

| Setting | Default | What it does |
| --- | --- | --- |
| Pinned units | none | Show units that have no `X-DevStack-*` tags |
| Hidden units | none | Hide tagged units you don't want in the menu |
| Auto reload | on | `daemon-reload` when unit or Quadlet files change |
| Notify on failure | on | Notification with Restart/Logs when a unit fails |
| Show resources | on | Memory and CPU in the menu |
| Sample interval | 2 s | How often resources refresh while the menu is open (1–60 s) |
| Terminal command | auto | Command prefix for logs, such as `ptyxis --` |

## CLI

`bin/devstack` manages the units from the terminal. Symlink it into your `PATH` to use it as `devstack`.

```sh
devstack install [name...]            # link units/quadlets, pull images, reload, validate with quadlet -dryrun
devstack status                       # one line per unit: state, uptime, memory, URL
devstack list
devstack new container <name> --image IMG [--port HOST[:CTR]] [--icon ICON] [--category CAT] [--url URL]
devstack new service   <name> --exec "CMD" [--icon ICON] [--category CAT] [--url URL]
devstack autostart <name> on|off
devstack uninstall [name...]
devstack doctor                       # checks systemd, podman, quadlet, linger, cgroups
```

Example `devstack status`:

```
○ ignore-lid             inactive/dead                 -          -
○ stay-awake             inactive/dead                 -          -
● web                    active/running              16m   29.3 MiB  http://localhost:8088
```

## Recipes

| You want | Command |
| --- | --- |
| A local LLM endpoint | `devstack new container llm --image ghcr.io/ggml-org/llama.cpp:server --port 8080 --category ai` |
| Ollama | `devstack new container ollama --image docker.io/ollama/ollama --port 11434 --category ai` |
| An SSH tunnel to a database | `devstack new service tunnel --exec "/usr/bin/ssh -N -L 5432:localhost:5432 db" --category net` |
| Keep the laptop awake during long builds | the bundled `stay-awake` unit |
| Work with the lid closed on an external monitor | the bundled `ignore-lid` unit |

For containers that need environment variables or volumes (Postgres, Redis, …), create them with `devstack new container`, then add `Environment=` or `Volume=` lines to the generated file in `units/quadlet/`. See `man podman-systemd.unit`.

## Requirements

- GNOME Shell 50
- systemd user session
- Podman with Quadlet (only for containers; plain services work without it)
- `gjs` (ships with GNOME) for the tests
- `make` (optional)

## FAQ

**Do I need containers?** No. Any systemd user service works: tag it, and it appears.

**Do my services keep running after I log out?** Only with lingering enabled: `loginctl enable-linger`.

**Is this another container manager like Docker Desktop or Pods?** No. DevStack doesn't manage images or create containers on its own. It shows and controls the systemd units you define, whether they are containers or plain processes, and it lives in the top bar instead of a separate window.

**What if I uninstall it?** Your units stay where they are and keep working with `systemctl --user`.

> [!WARNING]
> `ignore-lid` holds a `handle-lid-switch` block inhibitor, so closing the lid does **not** suspend the laptop. Turn it off before putting the laptop in a bag.

## Troubleshooting

- `bin/devstack doctor` checks systemd, Podman, Quadlet, the autostart target and lingering.
- Extension errors are logged by GNOME Shell: `journalctl --user -f -o cat /usr/bin/gnome-shell`.
- A unit doesn't appear? Check that its tags are in the `[Unit]` section, then use **Reload units** in the menu.
- Test changes safely in a nested shell: `make nested`.

## Development

```
units/                 source of truth for units, symlinked into ~/.config by bin/devstack
  stay-awake.service   gnome-session-inhibit idle+suspend
  ignore-lid.service   systemd-inhibit handle-lid-switch
  devstack-autostart.target, devstack-profile-coding.target
  quadlet/web.container (+ quadlet/web/ seed content for ~/.local/share/devstack/web)
templates/             used by `devstack new`
bin/devstack           CLI
extension/             the GNOME Shell extension (devstack@gnome-systemd-controller)
tests/                 gjs unit tests + live smoke test against systemd
```

```sh
make test                                          # unit tests: parser, sorting, status, formatting
make live                                          # real systemd: discovery, signals, sampling (toggles stay-awake)
make check                                         # syntax check of every module
make zip                                           # package for extensions.gnome.org
```

### Manual extension install

```sh
glib-compile-schemas extension/schemas
ln -sfn "$PWD/extension" ~/.local/share/gnome-shell/extensions/devstack@gnome-systemd-controller
gnome-extensions enable devstack@gnome-systemd-controller   # on Wayland, log out and in first
```

## Contributing

Issues and pull requests are welcome. Please run `make test` and `make check` before you open a pull request.

## License

DevStack is free software, licensed under the [GNU General Public License v2.0 or later](LICENSE), the same license as GNOME Shell.
